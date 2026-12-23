import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { appendAuditLog } from "@/db/governance-repository";
import {
  getRolePolicy,
  resolveRoleFromHeaders,
  type AgentRole,
} from "@/mastra/auth/scopes";

export type RolePermissionFlag =
  | "canManageMcp"
  | "canApproveLessons"
  | "canManageModels"
  | "canDecideApprovals"
  | "canManageDatabase";

export interface AuthorizeOptions {
  permission?: RolePermissionFlag;
  allowedRoles?: readonly AgentRole[];
  deniedAction: string;
  targetType: string;
  targetId: string;
  message: string;
  detail?: Record<string, unknown>;
}

/**
 * Enforces code-level RBAC against `ROLE_POLICIES` / explicit allowed roles
 * and always writes a redacted audit log entry when access is denied.
 */
export async function requireAuthorization(
  request: Request,
  options: AuthorizeOptions,
): Promise<
  | { ok: true; role: AgentRole }
  | { ok: false; role: AgentRole; response: NextResponse }
> {
  const role = resolveRoleFromHeaders(request.headers);
  const policy = getRolePolicy(role);

  const permittedByFlag = options.permission ? Boolean(policy[options.permission]) : true;
  const permittedByRole = options.allowedRoles
    ? options.allowedRoles.includes(role)
    : true;

  if (permittedByFlag && permittedByRole) {
    return { ok: true, role };
  }

  await appendAuditLog({
    actorRole: role,
    action: options.deniedAction,
    targetType: options.targetType,
    targetId: options.targetId,
    detail: {
      reason: "insufficient_role",
      ...(options.permission ? { requiredPermission: options.permission } : {}),
      ...(options.detail ?? {}),
    },
  });

  return {
    ok: false,
    role,
    response: NextResponse.json({ error: options.message }, { status: 403 }),
  };
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time token comparison using fixed-length SHA-256 digests so
 * length differences neither throw nor leak timing information.
 */
export function safeTokenEquals(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return crypto.timingSafeEqual(sha256Digest(provided), sha256Digest(expected));
}

export function verifyBearerToken(authHeader: string, secret: string): boolean {
  const trimmedSecret = secret.trim();
  if (!trimmedSecret) return false;
  if (!authHeader.startsWith("Bearer ")) return false;
  const provided = authHeader.slice("Bearer ".length).trim();
  return safeTokenEquals(provided, trimmedSecret);
}

export function matchesAnyToken(
  provided: string,
  allowedTokens: readonly string[],
): boolean {
  let matched = false;
  for (const expected of allowedTokens) {
    if (safeTokenEquals(provided, expected)) {
      matched = true;
    }
  }
  return matched;
}
