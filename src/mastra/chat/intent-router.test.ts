/**
 * Contract tests for the 3-tier chat intent router (`direct_reply` / `clarify` / `deep_research`).
 * Uses an isolated temp SQLite database and a loopback fake queue server; never
 * touches `data/nura.db` or makes external network calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Agent } from "@mastra/core/agent";
import { NextRequest } from "next/server";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-intent-router-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "test.db")}`;
process.env.MODEL_CONFIG_PATH = path.join(tempDir, "models.config.json");
process.env.OPENAI_API_KEY = "router-test-key";
process.env.GOOGLE_API_KEY = "router-test-google";
process.env.TAVILY_API_KEY = "router-test-tavily";
process.env.QUEUE_PROVIDER = "inngest";
process.env.INNGEST_EVENT_KEY = "router-test-inngest";

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`PASS | ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stderr.write(`FAIL | ${name}\n  ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function makeReq(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-nura-role": "viewer",
    },
    body: JSON.stringify(body),
  });
}

async function main() {
  const queueRequests: Array<Record<string, unknown>> = [];
  const queueServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        queueRequests.push(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        queueRequests.push({ raw });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => queueServer.listen(0, "127.0.0.1", resolve));
  const port = (queueServer.address() as { port: number }).port;
  process.env.INNGEST_EVENT_URL = `http://127.0.0.1:${port}`;

  const { client, ensureDbInitialized } = await import("@/db");
  const { listResearchRuns } = await import("@/db/repository");
  const platform = await import("@/db/platform-repository");
  const router = await import("@/mastra/chat/intent-router");
  // Stub the fast intent router so route tests never make external network calls.
  (router.chatRouterAgent as { generate: unknown }).generate = async (prompt: string) => ({
    object: {
      intent: "deep_research",
      reason: "test_stub",
      clarifyingQuestions: [],
      researchBrief: prompt.replace(/^[\s\S]*Latest user message:\s*/, "").trim(),
    },
  });
  const messagesRoute = await import("@/app/api/threads/[id]/messages/route");

  await ensureDbInitialized();

  const agent =
    (await platform.getAgentProfileById("deep-researcher")) ??
    (await platform.createAgentProfile({
      name: "Deep Researcher",
      description: "Research agent",
      rolePrompt: "You research topics thoroughly.",
      allowedMcpServers: [],
    }));

  // 20-query eval set across all 3 tiers
  const EVAL_SET: Array<{ query: string; expected: "direct_reply" | "clarify" | "deep_research" }> = [
    // 7 direct_reply (greetings, thanks, acks)
    { query: "hi", expected: "direct_reply" },
    { query: "Hello!", expected: "direct_reply" },
    { query: "xin chào bạn", expected: "direct_reply" },
    { query: "chào nura", expected: "direct_reply" },
    { query: "cảm ơn bạn", expected: "direct_reply" },
    { query: "thanks!", expected: "direct_reply" },
    { query: "ok", expected: "direct_reply" },
    // 6 clarify (vague / underspecified)
    { query: "help me", expected: "clarify" },
    { query: "giúp tôi", expected: "clarify" },
    { query: "nghiên cứu giúp", expected: "clarify" },
    { query: "compare", expected: "clarify" },
    { query: "so sánh giúp", expected: "clarify" },
    { query: "tôi nên làm gì", expected: "clarify" },
    // 7 deep_research (concrete topics)
    { query: "So sánh kiến trúc Next.js 16 và Remix cho app nội bộ 2026", expected: "deep_research" },
    { query: "Phân tích ưu nhược điểm của SQLite WAL so với PostgreSQL cho worker queue", expected: "deep_research" },
    { query: "Compare OpenAI Deep Research vs LangChain Open Deep Research architecture", expected: "deep_research" },
    { query: "Summarize OWASP LLM Top 10 prompt injection mitigations", expected: "deep_research" },
    { query: "Tổng hợp các tiêu chuẩn WCAG 2.2 AA quan trọng cho bảng dữ liệu mobile", expected: "deep_research" },
    { query: "Audit GitLab CI caching strategies for large TypeScript monorepos", expected: "deep_research" },
    { query: "Tìm hiểu cơ chế Circuit Breaker và exponential backoff trong LLM routing", expected: "deep_research" },
  ];

  await check("20-query eval set routes 100% accurately without LLM", async () => {
    assert.equal(EVAL_SET.length, 20);
    for (const item of EVAL_SET) {
      const decision = await router.routeChatIntent(
        { content: item.query, agentName: "Deep Researcher" },
        { useLlm: false },
      );
      assert.equal(
        decision.intent,
        item.expected,
        `Query "${item.query}" routed to ${decision.intent}, expected ${item.expected}`,
      );
    }
  });

  await check("capability questions in chat shorthand get a direct answer, real topics do not", () => {
    for (const q of ["m làm dc gì rab", "bạn làm được gì?", "mày làm đc gì", "bot giúp được những gì vậy", "what can you do"]) {
      const d = router.classifyChatIntentDeterministic(q, "dark-rabbit");
      assert.equal(d?.reason, "deterministic_capability_question", q);
      assert.ok(d?.directReply?.includes("dark-rabbit"));
    }
    for (const q of ["AI làm được gì cho ngành y tế", "Redis làm được gì", "bạn làm gì với lỗi 429 của Gemini"]) {
      assert.equal(router.classifyChatIntentDeterministic(q), null, q);
    }
  });

  await check("stripAgentMetadataPrefix & buildCleanResearchQuery never leak [Agent:...]", () => {
    const cleaned = router.buildCleanResearchQuery({
      content: "[Agent:Deep Researcher v2] Compare SQLite WAL vs Postgres",
      researchBrief: "[Agent:Deep Researcher v2] Compare SQLite WAL vs Postgres for job queues",
    });
    assert.equal(cleaned.includes("[Agent:"), false);
    assert.ok(cleaned.includes("SQLite WAL vs Postgres"));
  });

  await check("LLM router mock handles direct_reply, clarify, tool_agent, deep_research, and failure fallback", async () => {
    const d1 = await router.routeChatIntent(
      { content: "mấy giờ rồi bạn" },
      {
        classifyWithLlm: async () => ({
          intent: "direct_reply",
          reason: "chitchat",
          directReply: "Tôi không xem đồng hồ trực tiếp, nhưng bạn có thể kiểm tra góc phải màn hình.",
          clarifyingQuestions: [],
        }),
      },
    );
    assert.equal(d1.intent, "direct_reply");
    assert.ok(d1.directReply?.includes("đồng hồ"));

    const d2 = await router.routeChatIntent(
      { content: "tối ưu hệ thống giúp tôi" },
      {
        classifyWithLlm: async () => ({
          intent: "clarify",
          reason: "missing_system_scope",
          clarifyingQuestions: ["Hệ thống nào cần tối ưu?", "Mục tiêu là độ trễ hay chi phí?"],
        }),
      },
    );
    assert.equal(d2.intent, "clarify");
    assert.equal(d2.clarifyingQuestions.length, 2);

    const dTool = await router.routeChatIntent(
      { content: "tìm nhanh release note Next.js 16" },
      {
        classifyWithLlm: async () => ({
          intent: "tool_agent",
          reason: "quick_lookup",
          clarifyingQuestions: [],
          researchBrief: "[Agent:Deep Researcher v1] Look up Next.js 16 release highlights",
        }),
      },
    );
    assert.equal(dTool.intent, "tool_agent");
    assert.equal(dTool.researchBrief?.includes("[Agent:"), false);
    assert.ok(dTool.researchBrief?.includes("Next.js 16"));

    const d3 = await router.routeChatIntent(
      { content: "so sánh redis và dragonfIy" },
      {
        classifyWithLlm: async () => ({
          intent: "deep_research",
          reason: "concrete_comparison",
          clarifyingQuestions: [],
          researchBrief: "[Agent:Deep Researcher v1] Compare Redis vs Dragonfly throughput and memory",
        }),
      },
    );
    assert.equal(d3.intent, "deep_research");
    assert.equal(d3.researchBrief?.includes("[Agent:"), false);

    const fallback = await router.routeChatIntent(
      { content: "Evaluate Drizzle ORM vs Prisma bundle size" },
      {
        classifyWithLlm: async () => {
          throw new Error("provider timeout");
        },
      },
    );
    assert.equal(fallback.intent, "deep_research");
    assert.equal(fallback.reason, "router_unavailable_fallback");
    assert.equal(fallback.researchBrief, "Evaluate Drizzle ORM vs Prisma bundle size");
  });

  await check("POST /api/threads/[id]/messages creates 0 research_runs for direct_reply & clarify", async () => {
    const thread = await platform.createThread({
      title: "Router test",
      role: "viewer",
      ownerUserId: "anonymous:viewer",
      agentProfileId: agent.id,
    });

    for (const text of ["hi", "cảm ơn bạn", "giúp tôi", "compare"]) {
      const res = await messagesRoute.POST(
        makeReq(`http://localhost/api/threads/${thread.id}/messages`, {
          content: text,
          agentProfileId: agent.id,
        }),
        { params: Promise.resolve({ id: thread.id }) },
      );
      assert.equal(res.status, 200, `Expected 200 for "${text}"`);
      const body = (await res.json()) as {
        intent: string;
        runId: string | null;
        assistantMessage: { content: string };
      };
      assert.equal(body.runId, null, `Expected null runId for "${text}"`);
      assert.ok(body.assistantMessage.content.trim().length > 0, `Expected reply text for "${text}"`);
    }

    assert.equal((await listResearchRuns(50)).length, 0, "0 research_runs created");
    assert.equal(queueRequests.length, 0, "0 queue jobs enqueued");
  });

  await check("POST /api/threads/[id]/messages routes tool_agent to UnifiedAgentRuntime (HTTP 200, meta.activity, 0 research_runs)", async () => {
    const prevRouter = (router.chatRouterAgent as { generate: unknown }).generate;
    (router.chatRouterAgent as { generate: unknown }).generate = async () => ({
      object: {
        intent: "tool_agent",
        reason: "quick_tool_lookup",
        clarifyingQuestions: [],
        researchBrief: "Check quick fact about Mastra tools",
      },
    });
    // Temporarily stub model execution for the runtime agent without touching DB or network.
    const prevAgentGenerate = Agent.prototype.generate;
    Agent.prototype.generate = (async () => ({
      text: "Mastra tools support Zod input schemas and abort signals.",
      usage: { inputTokens: 120, outputTokens: 24 },
    })) as unknown as typeof Agent.prototype.generate;

    try {
      const thread = await platform.createThread({
        title: "Tool agent test",
        role: "viewer",
        ownerUserId: "anonymous:viewer",
        agentProfileId: agent.id,
      });
      const res = await messagesRoute.POST(
        makeReq(`http://localhost/api/threads/${thread.id}/messages`, {
          content: "Mastra tools có hỗ trợ AbortSignal không?",
          agentProfileId: agent.id,
        }),
        { params: Promise.resolve({ id: thread.id }) },
      );
      assert.equal(res.status, 200, "tool_agent must return HTTP 200");
      const body = (await res.json()) as {
        intent: string;
        runId: string | null;
        assistantMessage: {
          content: string;
          meta: { activity?: { kind?: string; status?: string; steps?: unknown[] } };
        };
      };
      assert.equal(body.intent, "tool_agent");
      assert.equal(body.runId, null);
      assert.ok(body.assistantMessage.content.includes("AbortSignal") || body.assistantMessage.content.includes("Zod"));
      assert.equal(body.assistantMessage.meta.activity?.kind, "tool_agent");
      assert.equal(body.assistantMessage.meta.activity?.status, "completed");
      assert.ok(Array.isArray(body.assistantMessage.meta.activity?.steps));
      assert.equal((await listResearchRuns(50)).length, 0, "tool_agent must create 0 research_runs");
      assert.equal(queueRequests.length, 0, "tool_agent must enqueue 0 Deep Research jobs");
    } finally {
      (router.chatRouterAgent as { generate: unknown }).generate = prevRouter;
      Agent.prototype.generate = prevAgentGenerate;
    }
  });

  await check("POST /api/threads/[id]/messages enqueues clean query without [Agent:] for deep_research", async () => {
    const thread = await platform.createThread({
      title: "Research test",
      role: "viewer",
      ownerUserId: "anonymous:viewer",
      agentProfileId: agent.id,
    });
    const res = await messagesRoute.POST(
      makeReq(`http://localhost/api/threads/${thread.id}/messages`, {
        content: "So sánh kiến trúc Next.js 16 và Remix cho app nội bộ",
        agentProfileId: agent.id,
      }),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(res.status, 202);
    assert.equal((await listResearchRuns(50)).length, 1);
    assert.equal(queueRequests.length, 1);
    const data = (queueRequests[0].data ?? queueRequests[0]) as { query?: string };
    assert.equal(String(data.query ?? "").includes("[Agent:"), false);
    assert.ok(String(data.query ?? "").includes("Next.js 16"));
  });

  queueServer.close();
  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles.
  }

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} intent router tests passed.\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`Fatal test error: ${String(err)}\n`);
  process.exit(1);
});
