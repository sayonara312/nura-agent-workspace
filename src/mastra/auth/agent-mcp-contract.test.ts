import assert from "node:assert/strict";
import {
  computeEffectiveMcpAccess,
  validateAgentServerAssignment,
} from "./effective-mcp";

async function main() {
  let passed = 0;
  let failed = 0;

  async function check(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`FAIL | ${name} -> ${msg}\n`);
    }
  }

  process.stdout.write("\n=== Nura Agent ↔ MCP Effective Access Contract Tests ===\n");

  const registered = [
    { id: "mattermost_local_1", enabled: true, missingEnvVars: [] },
    { id: "gitlab_local_1", enabled: false, missingEnvVars: [] },
    { id: "mattermost_bot", enabled: true, missingEnvVars: ["MATTERMOST_BOT_TOKEN"] },
    { id: "notion_prod", enabled: true, missingEnvVars: [] },
  ];

  await check("computeEffectiveMcpAccess enforces intersection across connection, agent, and role", () => {
    const admin = computeEffectiveMcpAccess({
      requestedServers: ["mattermost_local_1", "gitlab_local_1", "mattermost_bot", "ghost_srv"],
      registeredServers: registered,
      role: "admin",
    });
    assert.deepEqual(admin.effectiveServerIds, ["mattermost_local_1"]);
    assert.deepEqual(
      admin.blocked.map((b) => [b.id, b.reason]),
      [
        ["gitlab_local_1", "disabled"],
        ["mattermost_bot", "missing_env"],
        ["ghost_srv", "unknown_server"],
      ],
    );

    const viewer = computeEffectiveMcpAccess({
      requestedServers: ["mattermost_local_1"],
      registeredServers: registered,
      role: "viewer",
    });
    assert.deepEqual(viewer.effectiveServerIds, []);
    assert.deepEqual(viewer.blocked, [{ id: "mattermost_local_1", reason: "blocked_by_role" }]);
  });

  await check("validateAgentServerAssignment blocks wildcard, unknown servers, and role escalation", () => {
    const ids = registered.map((s) => s.id);

    const infraWildcard = validateAgentServerAssignment("infra", ["*"], ids);
    assert.equal(infraWildcard.ok, false);
    if (!infraWildcard.ok) {
      assert.equal(infraWildcard.status, 403);
      assert.equal(infraWildcard.reason, "wildcard_mcp_requires_admin");
    }

    const infraEscalate = validateAgentServerAssignment("infra", ["notion_prod"], ids);
    assert.equal(infraEscalate.ok, false);
    if (!infraEscalate.ok) {
      assert.equal(infraEscalate.status, 403);
      assert.equal(infraEscalate.reason, "exceeds_role_scope");
    }

    const adminUnknown = validateAgentServerAssignment("admin", ["does_not_exist"], ids);
    assert.equal(adminUnknown.ok, false);
    if (!adminUnknown.ok) {
      assert.equal(adminUnknown.status, 400);
      assert.equal(adminUnknown.reason, "unknown_server");
    }

    const adminValid = validateAgentServerAssignment("admin", ["mattermost_bot", "notion_prod"], ids);
    assert.equal(adminValid.ok, true);
    if (adminValid.ok) {
      assert.deepEqual(adminValid.sanitized, ["mattermost_bot", "notion_prod"]);
    }

    const emptyValid = validateAgentServerAssignment("infra", [], ids);
    assert.equal(emptyValid.ok, true);
  });

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} agent-MCP contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
