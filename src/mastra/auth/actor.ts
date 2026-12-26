import crypto from "node:crypto";
import { resolveRoleFromHeaders, type AgentRole } from "@/mastra/auth/scopes";

export type ThreadVisibility = "private" | "channel" | "team" | "schedule";

export type ActorSource =
  | "web"
  | "mattermost"
  | "telegram"
  | "webhook"
  | "schedule";

export interface ActorContext {
  userId: string;
  role: AgentRole;
  teamIds: string[];
  source: ActorSource;
}

const ROLE_RANK: Record<AgentRole, number> = {
  viewer: 0,
  product: 1,
  infra: 2,
  admin: 3,
};

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isProxyHeaderTrusted(headers: Headers): boolean {
  const proxySecret = process.env.NURA_AUTH_PROXY_SECRET?.trim();
  const isProduction = process.env.NODE_ENV === "production";
  if (!proxySecret) {
    return !isProduction;
  }
  const provided = headers.get("x-nura-proxy-secret")?.trim() ?? "";
  if (!provided) return false;
  return constantTimeEqual(provided, proxySecret);
}

function sanitizeIdentifier(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9._:@-]/g, "").slice(0, 100);
}

function parseTeamIds(raw: string | null): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((t) => sanitizeIdentifier(t).toLowerCase())
        .filter(Boolean),
    ),
  );
}

/**
 * Resolves the caller's `ActorContext` from upstream auth proxy headers.
 * Uses the same fail-closed secret verification as `resolveRoleFromHeaders`:
 * - When `NURA_AUTH_PROXY_SECRET` is set, `x-nura-user-id` and `x-nura-teams`
 *   are trusted ONLY if `x-nura-proxy-secret` matches in constant time.
 * - When `NODE_ENV === "production"` and `NURA_AUTH_PROXY_SECRET` is missing,
 *   identity headers are ignored and fail closed to `anonymous:viewer`.
 */
export function resolveActorFromHeaders(
  headers: Headers,
  source: ActorSource = "web",
): ActorContext {
  const role = resolveRoleFromHeaders(headers);
  if (!isProxyHeaderTrusted(headers)) {
    return {
      userId: `anonymous:${role}`,
      role,
      teamIds: [],
      source,
    };
  }

  const rawUserId = headers.get("x-nura-user-id");
  const sanitizedUserId = rawUserId ? sanitizeIdentifier(rawUserId) : "";
  const userId = sanitizedUserId || `anonymous:${role}`;
  const teamIds = parseTeamIds(headers.get("x-nura-teams"));

  return {
    userId,
    role,
    teamIds,
    source,
  };
}

export function createSystemActor(
  role: AgentRole = "admin",
  source: ActorSource = "schedule",
): ActorContext {
  return {
    userId: `system:${source}`,
    role,
    teamIds: [],
    source,
  };
}

export interface ThreadAccessTarget {
  ownerUserId?: string | null;
  teamId?: string | null;
  role: AgentRole;
  visibility?: ThreadVisibility | null;
}

export interface RunAccessTarget {
  ownerUserId?: string | null;
  role?: AgentRole | null;
  visibility?: ThreadVisibility | null;
}

/**
 * Code-enforced authorization for reading a thread.
 * Fail-closed defaults: unknown visibility behaves as `private`.
 */
export function canReadThread(
  actor: ActorContext,
  thread: ThreadAccessTarget,
): boolean {
  if (actor.role === "admin") return true;

  const visibility: ThreadVisibility = thread.visibility ?? "private";
  const isOwner =
    Boolean(thread.ownerUserId) && thread.ownerUserId === actor.userId;

  if (visibility === "private") {
    return isOwner;
  }

  if (visibility === "team") {
    if (isOwner) return true;
    const teamId = thread.teamId?.trim().toLowerCase();
    return Boolean(teamId) && actor.teamIds.includes(teamId!);
  }

  if (visibility === "channel") {
    if (isOwner) return true;
    const teamId = thread.teamId?.trim().toLowerCase();
    if (teamId && actor.teamIds.includes(teamId)) return true;
    return ROLE_RANK[actor.role] >= ROLE_RANK[thread.role];
  }

  if (visibility === "schedule") {
    return ROLE_RANK[actor.role] >= ROLE_RANK[thread.role];
  }

  return false;
}

/**
 * Code-enforced authorization for writing/renaming/posting to a thread.
 * Private threads are strictly owner-or-admin.
 */
export function canWriteThread(
  actor: ActorContext,
  thread: ThreadAccessTarget,
): boolean {
  if (actor.role === "admin") return true;

  const visibility: ThreadVisibility = thread.visibility ?? "private";
  const isOwner =
    Boolean(thread.ownerUserId) && thread.ownerUserId === actor.userId;

  if (visibility === "private") {
    return isOwner;
  }

  if (visibility === "schedule") {
    return (
      actor.role === "infra" &&
      ROLE_RANK[actor.role] >= ROLE_RANK[thread.role]
    );
  }

  return canReadThread(actor, thread);
}

/**
 * Code-enforced authorization for deleting a thread.
 * Owner can delete their own private thread; infra/admin can delete within role scope.
 */
export function canDeleteThread(
  actor: ActorContext,
  thread: ThreadAccessTarget,
): boolean {
  if (actor.role === "admin") return true;

  const visibility: ThreadVisibility = thread.visibility ?? "private";
  const isOwner =
    Boolean(thread.ownerUserId) && thread.ownerUserId === actor.userId;

  if (visibility === "private") {
    return isOwner || (actor.role === "infra" && !thread.ownerUserId);
  }

  return (
    actor.role === "infra" &&
    ROLE_RANK[actor.role] >= ROLE_RANK[thread.role]
  );
}

/**
 * Code-enforced authorization for reading a research run.
 */
export function canReadRun(
  actor: ActorContext,
  run: RunAccessTarget,
): boolean {
  if (actor.role === "admin") return true;

  const visibility: ThreadVisibility = run.visibility ?? "private";
  const runRole: AgentRole = run.role ?? "viewer";
  const isOwner =
    Boolean(run.ownerUserId) && run.ownerUserId === actor.userId;

  if (visibility === "private") {
    return isOwner;
  }

  if (visibility === "schedule" || visibility === "channel" || visibility === "team") {
    return isOwner || ROLE_RANK[actor.role] >= ROLE_RANK[runRole];
  }

  return false;
}

export function canManageRun(
  actor: ActorContext,
  run: RunAccessTarget,
): boolean {
  if (actor.role === "admin") return true;
  if (actor.role !== "infra") return false;
  const runRole: AgentRole = run.role ?? "viewer";
  return ROLE_RANK[actor.role] >= ROLE_RANK[runRole];
}

export class ActorForbiddenError extends Error {
  readonly resource: "thread" | "run";
  readonly resourceId: string;

  constructor(resource: "thread" | "run", resourceId: string, message?: string) {
    super(message ?? `Forbidden: cannot access ${resource} "${resourceId}".`);
    this.name = "ActorForbiddenError";
    this.resource = resource;
    this.resourceId = resourceId;
  }
}
