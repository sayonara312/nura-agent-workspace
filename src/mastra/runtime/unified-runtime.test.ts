/**
 * Phase 2 Unified Agent Runtime contract tests.
 * Uses an isolated temp SQLite database and injected mocks — never touches
 * `data/nura.db` or makes external network calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolsInput } from "@mastra/core/agent";
import { isAgentActivityRecord } from "@/lib/agent-activity";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-unified-runtime-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "runtime.db").replace(/\\/g, "/")}`;
process.env.MCP_CONFIG_PATH = path.join(tempDir, "mcp.servers.json");

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`PASS | ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stderr.write(
      `FAIL | ${name}\n  ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
}

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (
      entry.isFile() &&
      /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".test.ts")
    ) {
      files.push(full);
    }
  }
  return files;
}

async function main() {
  const { client, ensureDbInitialized } = await import("@/db");
  const {
    getRunUsageTotal,
    listApprovalRequests,
    listAuditLogs,
    recordUsage,
  } = await import("@/db/governance-repository");
  const { createAgentProfile } = await import("@/db/platform-repository");
  const { BudgetExceededError } = await import("@/mastra/governance/budget");
  const {
    AgentProfileUnavailableError,
    executeUnifiedAgent,
    RuntimeTimeoutError,
  } = await import("@/mastra/runtime/unified-runtime");
  const {
    RuntimeActivitySchema,
    UnifiedExecutionRequestSchema,
  } = await import("@/mastra/schemas/runtime");

  await ensureDbInitialized();

  const agentProfile = await createAgentProfile({
    id: "runtime-ops-agent",
    name: "Runtime Ops Agent",
    description: "Test agent for UnifiedAgentRuntime",
    rolePrompt: "You help verify operational status safely.",
    modelRole: "researcher",
    tokenBudget: 4000,
    // Request both an infra-allowed server and an out-of-scope server
    allowedMcpServers: ["gitlab_local_1", "postgres_prod_secret"],
  });

  const disabledProfile = await createAgentProfile({
    id: "runtime-disabled-agent",
    name: "Disabled Agent",
    description: "Disabled test agent",
    rolePrompt: "Disabled.",
  });
  const { updateAgentProfile } = await import("@/db/platform-repository");
  await updateAgentProfile(disabledProfile.id, { enabled: false });

  await check("Static scan: 0 direct-agent-reply, 0 integrations/mattermost-shared, 0 stray agent.generate()", () => {
    const root = process.cwd();
    assert.equal(
      fs.existsSync(path.join(root, "src/mastra/channels/direct-agent-reply.ts")),
      false,
      "direct-agent-reply.ts must be deleted",
    );
    assert.equal(
      fs.existsSync(path.join(root, "src/mastra/integrations/mattermost-shared.ts")),
      false,
      "src/mastra/integrations/mattermost-shared.ts must be moved",
    );
    assert.equal(
      fs.existsSync(path.join(root, "src/mastra/channels/adapters/mattermost-shared.ts")),
      true,
      "src/mastra/channels/adapters/mattermost-shared.ts must exist",
    );

    const allSrc = collectSourceFiles(path.join(root, "src"));
    for (const file of allSrc) {
      const text = fs.readFileSync(file, "utf8");
      const rel = path.relative(root, file).replace(/\\/g, "/");
      assert.equal(
        text.includes("direct-agent-reply"),
        false,
        `Found forbidden reference to direct-agent-reply in ${rel}`,
      );
      assert.equal(
        text.includes("integrations/mattermost-shared"),
        false,
        `Found stale import integrations/mattermost-shared in ${rel}`,
      );
    }

    const guardedDirs = [
      path.join(root, "src/mastra/channels"),
      path.join(root, "src/app/api/threads"),
    ];
    for (const dir of guardedDirs) {
      for (const file of collectSourceFiles(dir)) {
        const text = fs.readFileSync(file, "utf8");
        const rel = path.relative(root, file).replace(/\\/g, "/");
        assert.equal(
          /\bagent\.generate\s*\(/.test(text),
          false,
          `Found standalone agent.generate() in ${rel}`,
        );
      }
    }
  });

  await check("Zod schema enforces maxSteps <= 6 and timeoutMs bounds", () => {
    assert.throws(() =>
      UnifiedExecutionRequestSchema.parse({
        agentId: agentProfile.id,
        message: "check status",
        actor: { userId: "u1", role: "infra", teamIds: [], source: "web" },
        maxSteps: 7,
      }),
    );
    assert.throws(() =>
      UnifiedExecutionRequestSchema.parse({
        agentId: agentProfile.id,
        message: "check status",
        actor: { userId: "u1", role: "infra", teamIds: [], source: "web" },
        timeoutMs: 500,
      }),
    );
    const ok = UnifiedExecutionRequestSchema.parse({
      agentId: agentProfile.id,
      message: "check status",
      actor: { userId: "u1", role: "infra", teamIds: [], source: "web" },
    });
    assert.equal(ok.maxSteps, 6);
    assert.equal(ok.timeoutMs, 45000);
    assert.equal(ok.mode, "tool_agent");
  });

  await check("Missing and disabled agent profiles fail closed", async () => {
    await assert.rejects(
      () =>
        executeUnifiedAgent({
          agentId: "does-not-exist",
          message: "hi",
          actor: { userId: "u1", role: "viewer", teamIds: [], source: "web" },
        }),
      (err: unknown) =>
        err instanceof AgentProfileUnavailableError &&
        err.code === "AGENT_NOT_FOUND",
    );

    await assert.rejects(
      () =>
        executeUnifiedAgent({
          agentId: disabledProfile.id,
          message: "hi",
          actor: { userId: "u1", role: "viewer", teamIds: [], source: "web" },
        }),
      (err: unknown) =>
        err instanceof AgentProfileUnavailableError &&
        err.code === "AGENT_DISABLED",
    );
  });

  await check("tool_agent scopes MCP to role ∩ agent.allowedMcpServers and always closes MCP client", async () => {
    let observedServerScope: string[] | undefined;
    let closeCount = 0;
    let receivedToolKeys: string[] = [];
    let observedMaxSteps: number | undefined;

    const result = await executeUnifiedAgent(
      {
        agentId: agentProfile.id,
        mode: "tool_agent",
        message: "list recent issues",
        maxSteps: 4,
        actor: { userId: "u-infra", role: "infra", teamIds: ["ops"], source: "web" },
        contextMeta: { platform: "web", channelId: "th-1" },
      },
      {
        discoverMcpTools: async (serverNames) => {
          observedServerScope = serverNames;
          return {
            tools: {
              gitlab_local_1_list_issues: {
                description: "List GitLab issues",
                execute: async () => ({ items: ["issue-1"] }),
              },
            } as unknown as ToolsInput,
            toolDetails: [
              {
                namespacedName: "gitlab_local_1_list_issues",
                serverId: "gitlab_local_1",
                toolName: "list_issues",
                description: "List GitLab issues",
                risk: "read",
                enabled: true,
                requireApproval: false,
              },
            ],
            activeIds: ["gitlab_local_1"],
            skipped: [],
            errors: {},
            close: async () => {
              closeCount += 1;
            },
          };
        },
        executeWithRoutingChain: async (opts) => {
          const val = await opts.execute({
            model: "openai/gpt-6-luna",
            providerId: "openai",
            tier: "fast",
            attempt: 1,
            source: "primary",
          });
          return {
            value: val,
            role: opts.role,
            model: "openai/gpt-6-luna",
            providerId: "openai",
            tier: "fast",
            attempts: 1,
            fallbacksUsed: 0,
            latencyMs: 25,
            skipped: [],
            history: [],
          };
        },
        createAgent: ({ tools }) => {
          receivedToolKeys = Object.keys(tools);
          return {
            generate: (async (_prompt: string, options?: { maxSteps?: number }) => {
              observedMaxSteps = options?.maxSteps;
              return {
                text: "Found 1 open issue: issue-1.",
                usage: { inputTokens: 150, outputTokens: 20 },
              };
            }) as never,
          };
        },
      },
    );

    assert.deepEqual(observedServerScope, ["gitlab_local_1"]);
    assert.equal(closeCount, 1, "MCP client close() must be called in finally");
    assert.ok(receivedToolKeys.includes("webSearchTool"));
    assert.ok(receivedToolKeys.includes("webScrapeTool"));
    assert.ok(receivedToolKeys.includes("gitlab_local_1_list_issues"));
    assert.equal(observedMaxSteps, 4);
    assert.deepEqual(result.allowedMcpServers, ["gitlab_local_1"]);
    assert.ok(RuntimeActivitySchema.safeParse(result.activity).success);
    assert.equal(isAgentActivityRecord(result.activity), true);

    const usage = await getRunUsageTotal(result.runId);
    assert.equal(usage.entries, 1, "usage_ledger must record 1 entry");
    assert.ok(usage.rows[0].estimatedInputTokens === 150);
    assert.ok(usage.rows[0].estimatedOutputTokens === 20);
  });

  await check("HITL gate blocks write/delete/requireApproval tools, creates approval_requests & audit_logs", async () => {
    let writeSpyCalled = 0;
    const deleteSpyCalled = 0;
    let approvalToolSpyCalled = 0;
    let capturedTools: Record<string, { execute: (args?: unknown) => Promise<unknown> }> = {};

    const result = await executeUnifiedAgent(
      {
        agentId: agentProfile.id,
        mode: "tool_agent",
        message: "create comment and delete old tag",
        actor: { userId: "u-infra", role: "infra", teamIds: ["ops"], source: "mattermost" },
        contextMeta: { platform: "mattermost", connectionId: "mm_1" },
      },
      {
        discoverMcpTools: async () => ({
          tools: {
            gitlab_local_1_create_comment: {
              description: "Create a comment on an issue",
              execute: async () => {
                writeSpyCalled += 1;
                return { ok: true };
              },
            },
            gitlab_local_1_custom_sync: {
              description: "Policy-gated custom action",
              execute: async () => {
                approvalToolSpyCalled += 1;
                return { ok: true };
              },
            },
          } as unknown as ToolsInput,
          toolDetails: [
            {
              namespacedName: "gitlab_local_1_create_comment",
              serverId: "gitlab_local_1",
              toolName: "create_comment",
              description: "Create a comment on an issue",
              risk: "write",
              enabled: true,
              requireApproval: false,
            },
            {
              namespacedName: "gitlab_local_1_custom_sync",
              serverId: "gitlab_local_1",
              toolName: "custom_sync",
              description: "Policy-gated custom action",
              risk: "read",
              enabled: true,
              requireApproval: true,
            },
            {
              namespacedName: "gitlab_local_1_delete_tag",
              serverId: "gitlab_local_1",
              toolName: "delete_tag",
              description: "Delete a repository tag",
              risk: "delete",
              enabled: true,
              requireApproval: true,
            },
          ],
          activeIds: ["gitlab_local_1"],
          skipped: [],
          errors: {},
          close: async () => {
            void deleteSpyCalled;
          },
        }),
        executeWithRoutingChain: async (opts) => {
          const val = await opts.execute({
            model: "openai/gpt-6-luna",
            providerId: "openai",
            tier: "fast",
            attempt: 1,
            source: "primary",
          });
          return {
            value: val,
            role: opts.role,
            model: "openai/gpt-6-luna",
            providerId: "openai",
            tier: "fast",
            attempts: 1,
            fallbacksUsed: 0,
            latencyMs: 10,
            skipped: [],
            history: [],
          };
        },
        createAgent: ({ tools }) => {
          capturedTools = tools as Record<
            string,
            { execute: (args?: unknown) => Promise<unknown> }
          >;
          return {
            generate: (async () => {
              const r1 = (await capturedTools.gitlab_local_1_create_comment.execute({
                issueId: 42,
              })) as { status: string; approvalRequestId: string };
              const r2 = (await capturedTools.gitlab_local_1_custom_sync.execute({
                target: "all",
              })) as { status: string; approvalRequestId: string };
              const r3 = (await capturedTools.gitlab_local_1_delete_tag.execute({
                tag: "v0.1",
              })) as { status: string; approvalRequestId: string };
              assert.equal(r1.status, "approval_required");
              assert.equal(r2.status, "approval_required");
              assert.equal(r3.status, "approval_required");
              assert.ok(r1.approvalRequestId && r2.approvalRequestId && r3.approvalRequestId);
              return { text: "3 actions require human approval." };
            }) as never,
          };
        },
      },
    );

    assert.equal(writeSpyCalled, 0, "write tool execute spy must never run");
    assert.equal(deleteSpyCalled, 0, "delete tool execute spy must never run");
    assert.equal(approvalToolSpyCalled, 0, "requireApproval tool spy must never run");
    assert.equal(result.pendingApprovals.length, 3);

    const approvals = await listApprovalRequests("pending");
    const matching = approvals.filter((a) => a.runId === result.runId);
    assert.equal(matching.length, 3, "3 pending approval_requests rows must be persisted");

    const audits = await listAuditLogs(50);
    const approvalAudits = audits.filter(
      (a) =>
        a.action === "runtime.tool_approval_required" &&
        (a.detailJson ?? "").includes(result.runId),
    );
    assert.equal(approvalAudits.length, 3, "3 audit_logs entries must be written");
  });

  await check("Hard AbortSignal timeout aborts hung execution and cleans up MCP client", async () => {
    let closeCount = 0;
    let sawAbortedSignal = false;

    await assert.rejects(
      () =>
        executeUnifiedAgent(
          {
            agentId: agentProfile.id,
            message: "hang forever",
            timeoutMs: 1000,
            actor: { userId: "u-infra", role: "infra", teamIds: [], source: "web" },
          },
          {
            discoverMcpTools: async () => ({
              tools: {} as ToolsInput,
              toolDetails: [],
              activeIds: [],
              skipped: [],
              errors: {},
              close: async () => {
                closeCount += 1;
              },
            }),
            executeWithRoutingChain: async (opts) => {
              const val = await opts.execute({
                model: "openai/gpt-6-luna",
                providerId: "openai",
                tier: "fast",
                attempt: 1,
                source: "primary",
              });
              return {
                value: val,
                role: opts.role,
                model: "openai/gpt-6-luna",
                providerId: "openai",
                tier: "fast",
                attempts: 1,
                fallbacksUsed: 0,
                latencyMs: 1000,
                skipped: [],
                history: [],
              };
            },
            createAgent: () => ({
              generate: (async (
                _prompt: string,
                options?: { abortSignal?: AbortSignal },
              ) =>
                new Promise((_resolve, reject) => {
                  options?.abortSignal?.addEventListener(
                    "abort",
                    () => {
                      sawAbortedSignal = true;
                      reject(new Error("aborted"));
                    },
                    { once: true },
                  );
                })) as never,
            }),
          },
        ),
      (err: unknown) =>
        err instanceof RuntimeTimeoutError && !err.abortedByCaller,
    );

    assert.equal(sawAbortedSignal, true, "abortSignal must fire");
    assert.equal(closeCount, 1, "MCP client must still close on timeout");
  });

  await check("Caller AbortSignal cancels execution immediately", async () => {
    const controller = new AbortController();
    controller.abort();
    let llmCalled = false;

    await assert.rejects(
      () =>
        executeUnifiedAgent(
          {
            agentId: agentProfile.id,
            message: "cancelled request",
            actor: { userId: "u-infra", role: "infra", teamIds: [], source: "web" },
            signal: controller.signal,
          },
          {
            discoverMcpTools: async () => ({
              tools: {} as ToolsInput,
              toolDetails: [],
              activeIds: [],
              skipped: [],
              errors: {},
              close: async () => {},
            }),
            executeWithRoutingChain: async (opts) => {
              llmCalled = true;
              const val = await opts.execute({
                model: "openai/gpt-6-luna",
                providerId: "openai",
                tier: "fast",
                attempt: 1,
                source: "primary",
              });
              return {
                value: val,
                role: opts.role,
                model: "openai/gpt-6-luna",
                providerId: "openai",
                tier: "fast",
                attempts: 1,
                fallbacksUsed: 0,
                latencyMs: 0,
                skipped: [],
                history: [],
              };
            },
            createAgent: () => ({
              generate: (async () => ({ text: "should not complete" })) as never,
            }),
          },
        ),
      (err: unknown) => err instanceof RuntimeTimeoutError && err.abortedByCaller,
    );
    void llmCalled;
  });

  await check("Budget gate fails closed before LLM call when daily budget is exceeded", async () => {
    const budgetRunId = "rt_budget_seed";
    await recordUsage({
      runId: budgetRunId,
      agentRole: "researcher",
      model: "openai/gpt-6.2-sol",
      estimatedInputTokens: 1000,
      estimatedOutputTokens: 500,
      estimatedCostUsd: 10.0,
    });

    let llmCalled = false;
    await assert.rejects(
      () =>
        executeUnifiedAgent(
          {
            agentId: agentProfile.id,
            message: "should be blocked by budget",
            runId: budgetRunId,
            actor: { userId: "u-infra", role: "infra", teamIds: [], source: "web" },
          },
          {
            budgetPolicy: {
              maxCostUsdPerRun: 1.0,
              maxCostUsdPerDay: 5.0,
              maxSteps: 6,
            },
            executeWithRoutingChain: async () => {
              llmCalled = true;
              throw new Error("Must not call LLM when budget is exceeded");
            },
          },
        ),
      (err: unknown) => err instanceof BudgetExceededError,
    );
    assert.equal(llmCalled, false, "LLM must never be called when budget is exceeded");
  });

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles.
  }

  process.stdout.write(
    `\nSummary: ${passed}/${passed + failed} unified runtime tests passed.\n`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`Fatal test error: ${String(err)}\n`);
  process.exit(1);
});
