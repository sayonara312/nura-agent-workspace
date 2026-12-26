import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  BUILTIN_TOOL_IDS,
  CapabilityDeniedError,
  attenuateSubAgentCapabilities,
  buildCapabilityAuditDetail,
  normalizeAgentRole,
  resolveEffectiveCapabilities,
} from "./capabilities";

// Isolate SQLite DB BEFORE importing DB/route/worker modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-capabilities-test-"));
const tempDbPath = path.join(tempDir, "capabilities.db");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;
process.env.MCP_CONFIG_PATH = path.join(tempDir, "mcp.servers.json");
delete process.env.NURA_DEFAULT_ROLE;

interface BypassViolation {
  file: string;
  rule: string;
  detail: string;
}

function scanContentForBypass(
  relPath: string,
  content: string,
): BypassViolation[] {
  const violations: BypassViolation[] = [];
  const norm = relPath.replace(/\\/g, "/");

  // 1. Legacy generateAgentReply must never reappear
  if (/\bgenerateAgentReply\s*\(/.test(content)) {
    violations.push({
      file: norm,
      rule: "no-legacy-generateAgentReply",
      detail: "Found forbidden call to generateAgentReply(",
    });
  }

  // 2. runDeepResearchWithEvents may only be called from research-worker.ts (and declared in deep-research.ts)
  if (
    /\brunDeepResearchWithEvents\s*\(/.test(content) &&
    norm !== "src/mastra/workflows/deep-research.ts" &&
    norm !== "src/worker/research-worker.ts"
  ) {
    violations.push({
      file: norm,
      rule: "no-direct-runDeepResearchWithEvents",
      detail: "Direct call to runDeepResearchWithEvents( outside research-worker.ts",
    });
  }

  // 3. Callers of submitResearchRun( must reference the choke-point
  if (
    /\bsubmitResearchRun\s*\(/.test(content) &&
    norm !== "src/worker/submit-research-run.ts"
  ) {
    const hasChokePointRef =
      content.includes("authorizeAgentExecution") ||
      content.includes("authorizeExecution") ||
      content.includes("CapabilityDeniedError") ||
      content.includes("resolveEffectiveCapabilities");
    if (!hasChokePointRef) {
      violations.push({
        file: norm,
        rule: "submitResearchRun-requires-choke-point",
        detail: "Calls submitResearchRun( without referencing choke-point authorization",
      });
    }
  }

  // 4. Callers of executeUnifiedAgent( must reference the choke-point
  if (
    /\bexecuteUnifiedAgent\s*\(/.test(content) &&
    norm !== "src/mastra/runtime/unified-runtime.ts"
  ) {
    const hasChokePointRef =
      content.includes("authorizeAgentExecution") ||
      content.includes("authorizeExecution") ||
      content.includes("CapabilityDeniedError") ||
      content.includes("resolveEffectiveCapabilities");
    if (!hasChokePointRef) {
      violations.push({
        file: norm,
        rule: "executeUnifiedAgent-requires-choke-point",
        detail: "Calls executeUnifiedAgent( without referencing choke-point authorization",
      });
    }
  }

  return violations;
}

function collectProductionFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectProductionFiles(full, out);
    } else if (
      entry.isFile() &&
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".test.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  // === Scenarios 1-7: Pure capability rules ===
  // 1. Unknown roles always fall back to viewer
  assert.equal(normalizeAgentRole("superadmin"), "viewer");
  assert.equal(normalizeAgentRole(""), "viewer");
  assert.equal(normalizeAgentRole(undefined), "viewer");
  assert.equal(normalizeAgentRole("ADMIN"), "admin");

  // 2. Disabled agent is always denied and yields empty capabilities
  {
    const decision = resolveEffectiveCapabilities({
      actor: { role: "admin", userId: "u1" },
      channel: { platform: "web" },
      agent: {
        id: "deep-researcher",
        enabled: false,
        requestedMcpServers: ["mattermost_local_1"],
        requestedTools: ["web-search"],
        requestedSkills: ["daily-brief"],
      },
    });
    assert.equal(decision.allowed, false);
    assert.deepEqual(decision.deniedReasons, ["agent_disabled"]);
    assert.deepEqual(decision.allowedMcpServers, []);
    assert.deepEqual(decision.allowedTools, []);
    assert.deepEqual(decision.allowedSkills, []);
    assert.equal(decision.allowDynamicSubAgents, false);
    assert.equal(decision.maxSubAgents, 0);
  }

  // 3. Channel/user grant blocks unauthorized agent invocation (deny-by-default)
  {
    const decision = resolveEffectiveCapabilities({
      actor: { role: "product", userId: "u-mm-1", teamId: "team-sales" },
      channel: { platform: "mattermost", connectionId: "mm_sales" },
      agent: {
        id: "infra-ops",
        enabled: true,
        requestedMcpServers: ["gitlab_local_1"],
        requestedTools: ["web-search"],
        requestedSkills: ["ops-runbook"],
      },
      channelGrant: {
        allowedAgents: ["daily-news-brief"],
        allowedMcpServers: ["mattermost_local_1"],
        allowedTools: ["web-search"],
        allowedSkills: ["news-summary"],
      },
    });
    assert.equal(decision.allowed, false);
    assert.deepEqual(decision.deniedReasons, ["agent_not_allowed_on_channel"]);
    assert.deepEqual(decision.allowedMcpServers, []);
    assert.deepEqual(decision.allowedTools, []);
    assert.deepEqual(decision.allowedSkills, []);

    const audit = buildCapabilityAuditDetail(decision);
    assert.equal(audit.allowed, false);
    assert.equal(audit.platform, "mattermost");
    assert.equal(audit.connectionId, "mm_sales");
    assert.equal(audit.actorUserId, "u-mm-1");
    assert.deepEqual(audit.deniedReasons, ["agent_not_allowed_on_channel"]);
  }

  // 4. Strict 4-layer intersection across MCP, Tool, Skill (with dedup & trim)
  {
    const decision = resolveEffectiveCapabilities({
      actor: { role: "product", userId: "u2" },
      channel: { platform: "telegram", connectionId: "tg_bot_1" },
      agent: {
        id: "daily-news-brief",
        enabled: true,
        requestedMcpServers: [
          "mattermost_local_1",
          "gitlab_local_2",
          " mattermost_local_1 ",
          "unregistered_mcp",
        ],
        requestedTools: ["web-search", "sql_exec", "web-scrape"],
        requestedSkills: ["news-summary", "admin-only-skill"],
      },
      channelGrant: {
        allowedAgents: ["daily-news-brief"],
        allowedMcpServers: ["mattermost_local_1", "gitlab_local_2"],
        allowedTools: ["web-search", "web-scrape"],
        allowedSkills: ["news-summary"],
      },
      system: {
        registeredMcpServers: [
          "mattermost_local_1",
          "gitlab_local_1",
          "gitlab_local_2",
        ],
        registeredTools: ["web-search"],
        registeredSkills: ["news-summary", "ops-runbook"],
      },
    });
    assert.equal(decision.allowed, true);
    assert.deepEqual(decision.allowedMcpServers, ["mattermost_local_1"]);
    assert.deepEqual(decision.allowedTools, ["web-search"]);
    assert.deepEqual(decision.allowedSkills, ["news-summary"]);
    assert.ok(decision.deniedItems.mcpServers.includes("unregistered_mcp"));
    assert.ok(decision.deniedItems.mcpServers.includes("gitlab_local_2"));
    assert.ok(decision.deniedItems.tools.includes("sql_exec"));
    assert.ok(decision.deniedItems.tools.includes("web-scrape"));
    assert.ok(decision.deniedItems.skills.includes("admin-only-skill"));
  }

  // 5. Unknown role collapses to viewer (0 MCP servers)
  {
    const decision = resolveEffectiveCapabilities({
      actor: { role: "root_override", userId: "attacker" },
      channel: { platform: "webhook", connectionId: "wh_1" },
      agent: {
        id: "daily-news-brief",
        enabled: true,
        requestedMcpServers: ["mattermost_local_1", "gitlab_local_1"],
      },
    });
    assert.equal(decision.effectiveRole, "viewer");
    assert.deepEqual(decision.allowedMcpServers, []);
  }

  // 6. Sub-agent attenuation: sub ⊆ main ∩ user ∩ channel
  {
    const parent = resolveEffectiveCapabilities({
      actor: { role: "product", userId: "u3" },
      channel: { platform: "web" },
      agent: {
        id: "main-orchestrator",
        enabled: true,
        requestedMcpServers: ["mattermost_local_1", "gitlab_local_1"],
        requestedTools: ["web-search", "web-scrape"],
        requestedSkills: ["news-summary", "briefing"],
      },
    });
    const sub = attenuateSubAgentCapabilities({
      parent,
      subAgentId: "sub_econ_vn",
      requestedMcpServers: ["mattermost_local_1", "gitlab_local_2"],
      requestedTools: ["web-search", "shell_exec"],
      requestedSkills: ["news-summary", "admin-override"],
    });
    assert.equal(sub.allowed, true);
    assert.deepEqual(sub.allowedMcpServers, ["mattermost_local_1"]);
    assert.deepEqual(sub.allowedTools, ["web-search"]);
    assert.deepEqual(sub.allowedSkills, ["news-summary"]);
    assert.deepEqual(sub.clampedItems.mcpServers, ["gitlab_local_2"]);
    assert.deepEqual(sub.clampedItems.tools, ["shell_exec"]);
    assert.deepEqual(sub.clampedItems.skills, ["admin-override"]);
  }

  // 7. Denied parent cannot spawn any sub-agent
  {
    const deniedParent = resolveEffectiveCapabilities({
      actor: { role: "viewer", userId: "u4" },
      channel: { platform: "mattermost" },
      agent: { id: "restricted-agent", enabled: true, requestedMcpServers: [] },
      channelGrant: {
        allowedAgents: [],
        allowedMcpServers: [],
        allowedTools: [],
        allowedSkills: [],
      },
    });
    const sub = attenuateSubAgentCapabilities({
      parent: deniedParent,
      subAgentId: "sub_escape",
      requestedTools: ["web-search"],
    });
    assert.equal(sub.allowed, false);
    assert.equal(sub.deniedReason, "parent_not_allowed");
  }

  // 8. allowDynamicSubAgents: false blocks sub-agent spawning
  {
    const parentNoSub = resolveEffectiveCapabilities({
      actor: { role: "product", userId: "u5" },
      channel: { platform: "web" },
      agent: {
        id: "no-spawn-agent",
        enabled: true,
        requestedMcpServers: ["mattermost_local_1"],
        requestedTools: [...BUILTIN_TOOL_IDS],
        allowDynamicSubAgents: false,
        maxSubAgents: 1,
      },
    });
    assert.equal(parentNoSub.allowed, true);
    assert.equal(parentNoSub.allowDynamicSubAgents, false);
    assert.equal(parentNoSub.maxSubAgents, 1);

    const sub = attenuateSubAgentCapabilities({
      parent: parentNoSub,
      subAgentId: "sub_round2",
      requestedTools: ["web-search"],
    });
    assert.equal(sub.allowed, false);
    assert.equal(sub.deniedReason, "sub_agent_spawning_disabled");
    assert.deepEqual(sub.clampedItems.tools, ["web-search"]);
  }

  // === Scenarios 9-14: DB, API optimistic lock, choke-point runtime blocking ===
  const { client, ensureDbInitialized } = await import("@/db");
  const {
    ChannelGrantVersionConflictError,
    createChannelGrant,
    deleteChannelGrant,
    findEffectiveChannelGrant,
    updateChannelGrant,
  } = await import("@/db/channel-grants-repository");
  const { listAuditLogs } = await import("@/db/governance-repository");
  const { createAgentProfile } = await import("@/db/platform-repository");
  const channelGrantsRoute = await import("@/app/api/channel-grants/route");
  const channelGrantIdRoute = await import("@/app/api/channel-grants/[id]/route");
  const { submitResearchRun } = await import("@/worker/submit-research-run");
  const { ChannelDispatcher } = await import("@/mastra/channels/dispatcher");
  const { WebhookReplyAdapter } = await import(
    "@/mastra/channels/adapters/webhook-reply-adapter"
  );
  const { executeUnifiedAgent } = await import("@/mastra/runtime/unified-runtime");
  const {
    resolveSubAgentRuntimeBundle,
    runDeepResearchWithEvents,
  } = await import("@/mastra/workflows/deep-research");

  await ensureDbInitialized();

  // 9. channel_grants CRUD + specificity + optimistic lock
  {
    const created = await createChannelGrant({
      id: "mm_sales_test",
      name: "Mattermost #sales",
      platform: "mattermost",
      connectionId: "mm_conn_sales",
      teamId: "sales",
      defaultRole: "product",
      allowedAgents: ["daily-news-brief"],
      allowedMcpServers: ["mattermost_local_1"],
      allowedTools: ["web-search"],
      allowedSkills: ["deep-research-vn"],
      enabled: true,
    });
    assert.equal(created.version, 1);

    const matchedSpecific = await findEffectiveChannelGrant({
      platform: "mattermost",
      connectionId: "mm_conn_sales",
      teamId: "sales",
    });
    assert.equal(matchedSpecific?.id, "mm_sales_test");

    const matchedDefault = await findEffectiveChannelGrant({
      platform: "mattermost",
      connectionId: "other_conn",
      teamId: "other_team",
    });
    assert.equal(matchedDefault?.id, "mattermost_default");

    const updated = await updateChannelGrant(
      "mm_sales_test",
      { scopeLabel: "Updated sales scope" },
      1,
    );
    assert.equal(updated?.version, 2);

    await assert.rejects(
      () => updateChannelGrant("mm_sales_test", { scopeLabel: "Stale write" }, 1),
      (err: unknown) =>
        err instanceof ChannelGrantVersionConflictError &&
        err.statusCode === 409 &&
        err.currentVersion === 2,
    );

    assert.equal(await deleteChannelGrant("mm_sales_test"), true);
  }

  // 10. HTTP API /api/channel-grants optimistic lock (409) & non-admin escalation block
  {
    const createRes = await channelGrantsRoute.POST(
      new NextRequest("http://localhost/api/channel-grants", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({
          id: "tg_api_test",
          name: "Telegram Sales",
          platform: "telegram",
          defaultRole: "product",
          allowedAgents: ["deep-researcher"],
          allowedMcpServers: ["mattermost_local_1"],
          allowedTools: ["web-search"],
          allowedSkills: [],
        }),
      }),
    );
    assert.equal(createRes.status, 201);

    // Duplicate ID returns 409 with clean error message (no raw SQLite text)
    const dupRes = await channelGrantsRoute.POST(
      new NextRequest("http://localhost/api/channel-grants", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({
          id: "tg_api_test",
          name: "Telegram Duplicate",
          platform: "telegram",
          defaultRole: "product",
          allowedAgents: ["deep-researcher"],
          allowedMcpServers: [],
          allowedTools: ["web-search"],
          allowedSkills: [],
        }),
      }),
    );
    assert.equal(dupRes.status, 409);
    const dupBody = (await dupRes.json()) as { error: string; code?: string };
    assert.equal(dupBody.code, "CONFLICT");
    assert.ok(!/SQLITE_CONSTRAINT/i.test(dupBody.error));

    // infra cannot assign out-of-scope MCP server on POST/PATCH
    const outOfScopeCreate = await channelGrantsRoute.POST(
      new NextRequest("http://localhost/api/channel-grants", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({
          id: "tg_scope_violation",
          name: "Telegram Out Of Scope",
          platform: "telegram",
          defaultRole: "product",
          allowedAgents: ["deep-researcher"],
          allowedMcpServers: ["secret_prod_db_mcp"],
          allowedTools: ["web-search"],
          allowedSkills: [],
        }),
      }),
    );
    assert.equal(outOfScopeCreate.status, 403);

    // infra cannot modify or delete a grant whose existing defaultRole is admin
    const adminGrantRes = await channelGrantsRoute.POST(
      new NextRequest("http://localhost/api/channel-grants", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "admin",
        },
        body: JSON.stringify({
          id: "admin_protected_grant",
          name: "Admin Protected",
          platform: "custom",
          defaultRole: "admin",
          allowedAgents: ["*"],
          allowedMcpServers: [],
          allowedTools: ["*"],
          allowedSkills: [],
        }),
      }),
    );
    assert.equal(adminGrantRes.status, 201);

    const infraPatchAdmin = await channelGrantIdRoute.PATCH(
      new NextRequest("http://localhost/api/channel-grants/admin_protected_grant", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({ expectedVersion: 1, enabled: false }),
      }),
      { params: Promise.resolve({ id: "admin_protected_grant" }) },
    );
    assert.equal(infraPatchAdmin.status, 403);

    const infraDeleteAdmin = await channelGrantIdRoute.DELETE(
      new NextRequest("http://localhost/api/channel-grants/admin_protected_grant", {
        method: "DELETE",
        headers: { "x-nura-role": "infra" },
      }),
      { params: Promise.resolve({ id: "admin_protected_grant" }) },
    );
    assert.equal(infraDeleteAdmin.status, 403);

    await deleteChannelGrant("admin_protected_grant");

    // built-in default identity fields are locked
    const lockIdentityRes = await channelGrantIdRoute.PATCH(
      new NextRequest("http://localhost/api/channel-grants/web_default", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "admin",
        },
        body: JSON.stringify({ expectedVersion: 1, platform: "telegram" }),
      }),
      { params: Promise.resolve({ id: "web_default" }) },
    );
    assert.equal(lockIdentityRes.status, 400);

    // infra cannot escalate defaultRole to admin
    const escalateRes = await channelGrantIdRoute.PATCH(
      new NextRequest("http://localhost/api/channel-grants/tg_api_test", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({ expectedVersion: 1, defaultRole: "admin" }),
      }),
      { params: Promise.resolve({ id: "tg_api_test" }) },
    );
    assert.equal(escalateRes.status, 403);

    // valid PATCH v1 -> v2
    const okPatch = await channelGrantIdRoute.PATCH(
      new NextRequest("http://localhost/api/channel-grants/tg_api_test", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({ expectedVersion: 1, enabled: false }),
      }),
      { params: Promise.resolve({ id: "tg_api_test" }) },
    );
    assert.equal(okPatch.status, 200);
    const okBody = (await okPatch.json()) as { grant: { version: number; enabled: boolean } };
    assert.equal(okBody.grant.version, 2);
    assert.equal(okBody.grant.enabled, false);

    // stale PATCH with expectedVersion=1 returns 409 Conflict
    const conflictRes = await channelGrantIdRoute.PATCH(
      new NextRequest("http://localhost/api/channel-grants/tg_api_test", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-nura-role": "infra",
        },
        body: JSON.stringify({ expectedVersion: 1, enabled: true }),
      }),
      { params: Promise.resolve({ id: "tg_api_test" }) },
    );
    assert.equal(conflictRes.status, 409);
    const conflictBody = (await conflictRes.json()) as { currentVersion: number; code: string };
    assert.equal(conflictBody.code, "VERSION_CONFLICT");
    assert.equal(conflictBody.currentVersion, 2);

    // built-in default cannot be deleted
    const delDefaultRes = await channelGrantIdRoute.DELETE(
      new NextRequest("http://localhost/api/channel-grants/web_default", {
        method: "DELETE",
        headers: { "x-nura-role": "admin" },
      }),
      { params: Promise.resolve({ id: "web_default" }) },
    );
    assert.equal(delDefaultRes.status, 400);

    await deleteChannelGrant("tg_api_test");
  }

  // 11. submitResearchRun hard-blocks denied capability (0 createRun / enqueueJob)
  {
    let createCalled = false;
    let enqueueCalled = false;
    const deniedDecision = resolveEffectiveCapabilities({
      actor: { role: "viewer", userId: "blocked-user" },
      channel: { platform: "mattermost", connectionId: "mm_blocked" },
      agent: { id: "infra-ops", enabled: true, requestedMcpServers: [] },
      channelGrant: {
        allowedAgents: [],
        allowedMcpServers: [],
        allowedTools: [],
        allowedSkills: [],
      },
    });
    await assert.rejects(
      () =>
        submitResearchRun(
          {
            capabilities: deniedDecision,
            job: {
              query: "restricted query",
              maxSubAgents: 2,
              mode: "live",
              role: "viewer",
            },
          },
          {
            createRun: async () => {
              createCalled = true;
              return "should-not-exist";
            },
            enqueueJob: async () => {
              enqueueCalled = true;
              return { provider: "mock", enqueuedAt: new Date().toISOString() };
            },
          },
        ),
      (err: unknown) => err instanceof CapabilityDeniedError,
    );
    assert.equal(createCalled, false);
    assert.equal(enqueueCalled, false);
    const logs = await listAuditLogs(20);
    assert.ok(logs.some((l) => l.action === "run.capability_denied"));
  }

  // 12. ChannelDispatcher.dispatch hard-blocks denied channel grant (0 executeUnified / submitResearchRun)
  {
    const audits: Array<{ action: string }> = [];
    let unifiedCalled = false;
    let runCreated = false;
    const dispatcher = new ChannelDispatcher({
      checkReadiness: () => ({
        ready: true,
        hasLlm: true,
        hasSearch: true,
        configuredLlmIds: ["openai"],
        missing: [],
        message: "ok",
      }),
      authorizeExecution: async (input, deps) => {
        const decision = resolveEffectiveCapabilities({
          actor: { role: input.actor.role, userId: input.actor.userId ?? undefined },
          channel: { platform: input.channel.platform, connectionId: input.channel.connectionId ?? undefined },
          agent: { id: input.agentId ?? "deep-researcher", enabled: true, requestedMcpServers: [] },
          channelGrant: {
            allowedAgents: [],
            allowedMcpServers: [],
            allowedTools: [],
            allowedSkills: [],
          },
        });
        await deps?.auditLog?.({
          actorRole: decision.effectiveRole,
          action: "channel.capability_denied",
          targetType: "agent",
          targetId: decision.agentId,
          detail: buildCapabilityAuditDetail(decision),
        });
        return decision;
      },
      executeUnified: async () => {
        unifiedCalled = true;
        throw new Error("must not be called");
      },
      createRun: async () => {
        runCreated = true;
        return "must-not-exist";
      },
      auditLog: async (entry) => {
        audits.push({ action: entry.action });
      },
    });
    const adapter = new WebhookReplyAdapter({
      id: "mm_denied",
      platform: "mattermost",
      enabled: true,
      mode: "webhook",
      defaultRole: "viewer",
    });
    const outcome = await dispatcher.dispatch(
      {
        connectionId: "mm_denied",
        platform: "mattermost",
        externalEventId: "evt_deny_1",
        channelId: "ch1",
        threadId: "th1",
        userId: "u1",
        userName: "alice",
        teamDomain: "sales",
        text: "phân tích lỗi hệ thống",
        isDirectMessage: true,
        isMention: false,
      },
      adapter,
    );
    assert.equal(outcome.status, "denied");
    assert.ok(outcome.deniedReasons?.includes("agent_not_allowed_on_channel"));
    assert.equal(unifiedCalled, false);
    assert.equal(runCreated, false);
    assert.ok(adapter.replyText.includes("từ chối"));
    assert.ok(audits.some((a) => a.action === "channel.capability_denied"));
  }

  // 13. executeUnifiedAgent blocks denied capability & strips disallowed built-in tools
  {
    const scopedProfile = await createAgentProfile({
      id: "cap-scoped-agent",
      name: "Scoped Agent",
      description: "Test tool filtering",
      rolePrompt: "Be concise.",
      allowedMcpServers: [],
      allowedTools: ["web-search"],
    });

    const deniedCaps = resolveEffectiveCapabilities({
      actor: { role: "viewer", userId: "u-deny" },
      channel: { platform: "web" },
      agent: { id: scopedProfile.id, enabled: true, requestedMcpServers: [] },
      channelGrant: {
        allowedAgents: [],
        allowedMcpServers: [],
        allowedTools: [],
        allowedSkills: [],
      },
    });

    await assert.rejects(
      () =>
        executeUnifiedAgent(
          {
            agentId: scopedProfile.id,
            message: "test denied",
            actor: { userId: "u-deny", role: "viewer", teamIds: [], source: "web" },
            capabilities: deniedCaps,
          },
          { enforceBudgetCap: async () => ({} as never) },
        ),
      (err: unknown) => err instanceof CapabilityDeniedError,
    );

    let capturedToolKeys: string[] = [];
    const allowedSearchOnlyCaps = resolveEffectiveCapabilities({
      actor: { role: "viewer", userId: "u-ok" },
      channel: { platform: "web" },
      agent: {
        id: scopedProfile.id,
        enabled: true,
        requestedMcpServers: [],
        requestedTools: ["web-search"],
      },
      system: { registeredTools: [...BUILTIN_TOOL_IDS] },
    });

    await executeUnifiedAgent(
      {
        agentId: scopedProfile.id,
        message: "search only",
        actor: { userId: "u-ok", role: "viewer", teamIds: [], source: "web" },
        capabilities: allowedSearchOnlyCaps,
      },
      {
        enforceBudgetCap: async () => ({} as never),
        recordUsage: async () => {},
        appendAuditLog: async () => ({} as never),
        createAgent: ({ tools }) => {
          capturedToolKeys = Object.keys(tools);
          return {
            generate: async () => ({ text: "ok" }) as never,
          };
        },
        executeWithRoutingChain: async ({ role, execute }) => ({
          value: await execute({
            model: "mock/model",
            providerId: "openai",
            tier: "fast",
            attempt: 1,
            source: "primary",
          }),
          role,
          tier: "fast",
          model: "mock/model",
          providerId: "openai",
          attempts: 1,
          fallbacksUsed: 0,
          latencyMs: 5,
          skipped: [],
          history: [],
        }),
      },
    );
    assert.deepEqual(capturedToolKeys, ["webSearchTool"]);
  }

  // 14. runDeepResearchWithEvents fails closed + resolveSubAgentRuntimeBundle filters MCP, tools, skills
  {
    const deniedParent = resolveEffectiveCapabilities({
      actor: { role: "viewer" },
      channel: { platform: "web" },
      agent: { id: "deep-researcher", enabled: true, requestedMcpServers: [] },
      channelGrant: {
        allowedAgents: [],
        allowedMcpServers: [],
        allowedTools: [],
        allowedSkills: [],
      },
    });
    await assert.rejects(
      () =>
        runDeepResearchWithEvents("test query", 2, () => {}, {
          capabilities: deniedParent,
        }),
      (err: unknown) => err instanceof CapabilityDeniedError,
    );

    const parent = resolveEffectiveCapabilities({
      actor: { role: "product" },
      channel: { platform: "mattermost" },
      agent: {
        id: "deep-researcher",
        enabled: true,
        requestedMcpServers: ["mattermost_local_1"],
        requestedTools: ["web-search"],
        requestedSkills: ["deep-research-vn"],
        allowDynamicSubAgents: true,
        maxSubAgents: 2,
      },
      system: { registeredTools: [...BUILTIN_TOOL_IDS] },
    });
    const bundle = resolveSubAgentRuntimeBundle({
      parentCapabilities: parent,
      subAgentId: "sub_filtered",
      requestedMcpServers: ["mattermost_local_1", "gitlab_local_2"],
      requestedTools: ["web-search", "web-scrape"],
      requestedSkills: ["deep-research-vn", "admin-override"],
      mcpTools: {
        mattermost_local_1_read: { id: "mm_read" },
        gitlab_local_2_delete: { id: "gl_del" },
      },
      mcpActiveIds: ["mattermost_local_1", "gitlab_local_2"],
      loadedSkills: [
        { id: "deep-research-vn", name: "Research", version: 1, instructions: "ok" },
        { id: "admin-override", name: "Admin", version: 1, instructions: "nope" },
      ],
    });
    assert.equal(bundle.subCaps.allowed, true);
    assert.equal(bundle.hasClamped, true);
    assert.deepEqual(Object.keys(bundle.scopedBuiltinTools), ["webSearchTool"]);
    assert.deepEqual(Object.keys(bundle.scopedMcpTools), ["mattermost_local_1_read"]);
    assert.deepEqual(
      bundle.scopedSkills.map((s) => s.id),
      ["deep-research-vn"],
    );
  }

  // 15. Static CI Bypass Guard across entire src/ (plus negative self-tests)
  {
    assert.ok(
      scanContentForBypass("src/app/api/evil/route.ts", "generateAgentReply(x)").length > 0,
      "scanner must catch legacy generateAgentReply(",
    );
    assert.ok(
      scanContentForBypass("src/app/api/evil/route.ts", "runDeepResearchWithEvents(q, 1, e)").length > 0,
      "scanner must catch direct runDeepResearchWithEvents( outside worker",
    );
    assert.ok(
      scanContentForBypass("src/app/api/evil/route.ts", "await submitResearchRun({ job })").length > 0,
      "scanner must catch unguarded submitResearchRun(",
    );
    assert.ok(
      scanContentForBypass("src/app/api/evil/route.ts", "await executeUnifiedAgent(req)").length > 0,
      "scanner must catch unguarded executeUnifiedAgent(",
    );

    const rootDir = process.cwd();
    const files = collectProductionFiles(path.join(rootDir, "src"));
    const allViolations: BypassViolation[] = [];
    for (const full of files) {
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      const content = fs.readFileSync(full, "utf8");
      allViolations.push(...scanContentForBypass(rel, content));
    }

    // Core choke-points must enforce CapabilityDeniedError internally
    for (const [rel, requiredTokens] of [
      [
        "src/worker/submit-research-run.ts",
        ["authorizeAgentExecution", "CapabilityDeniedError"],
      ],
      [
        "src/mastra/runtime/unified-runtime.ts",
        ["authorizeAgentExecution", "CapabilityDeniedError"],
      ],
      [
        "src/mastra/workflows/deep-research.ts",
        ["resolveEffectiveCapabilities", "CapabilityDeniedError", "attenuateSubAgentCapabilities"],
      ],
      [
        "src/app/api/runs/[id]/replay/route.ts",
        ["resolveActorFromHeaders", "ownerUserId: actor.userId", "visibility: \"private\""],
      ],
    ] as const) {
      const text = fs.readFileSync(path.join(rootDir, rel), "utf8");
      for (const tok of requiredTokens) {
        assert.ok(text.includes(tok), `${rel} must contain ${tok}`);
      }
    }

    assert.deepEqual(
      allViolations,
      [],
      `Static CI choke-point bypass detected:\n${allViolations
        .map((v) => `  - ${v.file} [${v.rule}] ${v.detail}`)
        .join("\n")}`,
    );
  }

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles after close().
  }

  console.log("capabilities-contract tests passed (15/15 scenarios)");
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
