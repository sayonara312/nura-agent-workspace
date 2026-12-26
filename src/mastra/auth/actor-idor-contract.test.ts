import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

// Isolate SQLite DB BEFORE importing DB/route modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-idor-test-"));
const tempDbPath = path.join(tempDir, "idor.db");
process.env.DATABASE_URL = `file:${tempDbPath.replace(/\\/g, "/")}`;
delete process.env.NURA_DEFAULT_ROLE;
delete process.env.NURA_AUTH_PROXY_SECRET;
process.env.OPENAI_API_KEY = "sk-test-idor-only";
process.env.TAVILY_API_KEY = "tvly-test-idor-only";

function makeReq(
  url: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  headers: Record<string, string>,
  body?: unknown,
) {
  const h = new Headers(headers);
  if (body !== undefined && !h.has("content-type")) {
    h.set("content-type", "application/json");
  }
  return new NextRequest(url, {
    method,
    headers: h,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function main() {
  const { client, ensureDbInitialized } = await import("@/db");
  const { listAuditLogs } = await import("@/db/governance-repository");
  const { createThread, getThreadWithMessages } = await import("@/db/platform-repository");
  const { createResearchRun, getResearchRunById } = await import("@/db/repository");
  const { ActorForbiddenError, resolveActorFromHeaders } = await import("@/mastra/auth/actor");

  const threadsRoute = await import("@/app/api/threads/route");
  const threadIdRoute = await import("@/app/api/threads/[id]/route");
  const threadMessagesRoute = await import("@/app/api/threads/[id]/messages/route");
  const runsRoute = await import("@/app/api/runs/route");
  const runIdRoute = await import("@/app/api/runs/[id]/route");
  const runExportRoute = await import("@/app/api/runs/[id]/export/route");
  const schedulesRoute = await import("@/app/api/schedules/route");

  await ensureDbInitialized();

  let passed = 0;
  let failed = 0;
  async function check(name: string, fn: () => Promise<void>) {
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

  async function expectAudit(action: string, actorRole?: string) {
    const logs = await listAuditLogs(50);
    assert.ok(
      logs.some((l) => l.action === action && (!actorRole || l.actorRole === actorRole)),
      `Expected audit log action="${action}" role="${actorRole ?? "*"}"`,
    );
  }

  const userA = { "x-nura-role": "viewer", "x-nura-user-id": "alice", "x-nura-teams": "alpha" };
  const userB = { "x-nura-role": "viewer", "x-nura-user-id": "bob", "x-nura-teams": "beta" };
  const productB = { "x-nura-role": "product", "x-nura-user-id": "bob", "x-nura-teams": "beta" };
  const teamMemberA2 = { "x-nura-role": "viewer", "x-nura-user-id": "alice2", "x-nura-teams": "alpha" };
  const infraHeaders = { "x-nura-role": "infra", "x-nura-user-id": "ops1" };
  const adminHeaders = { "x-nura-role": "admin", "x-nura-user-id": "root" };

  process.stdout.write("\n=== Nura ActorContext IDOR Isolation Contract Tests ===\n");

  await check("resolveActorFromHeaders fails closed in production without proxy secret", async () => {
    const env = process.env as Record<string, string | undefined>;
    const prevNodeEnv = env.NODE_ENV;
    const prevSecret = env.NURA_AUTH_PROXY_SECRET;
    try {
      env.NODE_ENV = "production";
      delete env.NURA_AUTH_PROXY_SECRET;
      const untrusted = resolveActorFromHeaders(
        new Headers({ "x-nura-role": "admin", "x-nura-user-id": "alice", "x-nura-teams": "alpha" }),
      );
      assert.equal(untrusted.role, "viewer");
      assert.equal(untrusted.userId, "anonymous:viewer");
      assert.deepEqual(untrusted.teamIds, []);

      env.NURA_AUTH_PROXY_SECRET = "secret-xyz";
      const wrongSecret = resolveActorFromHeaders(
        new Headers({
          "x-nura-role": "admin",
          "x-nura-user-id": "alice",
          "x-nura-proxy-secret": "nope",
        }),
      );
      assert.equal(wrongSecret.role, "viewer");
      assert.equal(wrongSecret.userId, "anonymous:viewer");

      const trusted = resolveActorFromHeaders(
        new Headers({
          "x-nura-role": "product",
          "x-nura-user-id": "alice",
          "x-nura-teams": "Alpha, core",
          "x-nura-proxy-secret": "secret-xyz",
        }),
      );
      assert.equal(trusted.role, "product");
      assert.equal(trusted.userId, "alice");
      assert.deepEqual(trusted.teamIds, ["alpha", "core"]);
    } finally {
      if (prevNodeEnv === undefined) delete env.NODE_ENV;
      else env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete env.NURA_AUTH_PROXY_SECRET;
      else env.NURA_AUTH_PROXY_SECRET = prevSecret;
    }
  });

  await check("private thread IDOR: User B cannot list/read/patch/delete/message User A's thread", async () => {
    const createRes = await threadsRoute.POST(
      makeReq("http://localhost/api/threads", "POST", userA, {
        title: "Alice private thread",
        visibility: "private",
      }),
    );
    assert.equal(createRes.status, 201);
    const { thread } = (await createRes.json()) as { thread: { id: string; ownerUserId: string; visibility: string } };
    assert.equal(thread.ownerUserId, "alice");
    assert.equal(thread.visibility, "private");

    // Repository layer rejects Bob directly
    await assert.rejects(
      () => getThreadWithMessages(thread.id, resolveActorFromHeaders(new Headers(userB))),
      ActorForbiddenError,
    );

    // GET /api/threads excludes Alice's private thread for Bob (viewer & product)
    for (const hdr of [userB, productB]) {
      const listRes = await threadsRoute.GET(makeReq("http://localhost/api/threads", "GET", hdr));
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as { threads: Array<{ id: string }> };
      assert.equal(listBody.threads.some((t) => t.id === thread.id), false);
    }

    // GET /api/threads/[id]
    const getDenied = await threadIdRoute.GET(
      makeReq(`http://localhost/api/threads/${thread.id}`, "GET", userB),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(getDenied.status, 403);
    await expectAudit("thread.read_denied", "viewer");

    // PATCH /api/threads/[id]
    const patchDenied = await threadIdRoute.PATCH(
      makeReq(`http://localhost/api/threads/${thread.id}`, "PATCH", userB, { title: "Hijacked" }),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(patchDenied.status, 403);
    await expectAudit("thread.update_denied", "viewer");

    // DELETE /api/threads/[id] (even infra cannot delete Alice's owned private thread)
    const delDenied = await threadIdRoute.DELETE(
      makeReq(`http://localhost/api/threads/${thread.id}`, "DELETE", infraHeaders),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(delDenied.status, 403);
    await expectAudit("thread.delete_denied", "infra");

    // POST /api/threads/[id]/messages
    const msgDenied = await threadMessagesRoute.POST(
      makeReq(`http://localhost/api/threads/${thread.id}/messages`, "POST", userB, {
        content: "Injecting into Alice thread",
      }),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(msgDenied.status, 403);
    await expectAudit("thread.message_denied", "viewer");

    // Owner Alice can read & rename
    const getOk = await threadIdRoute.GET(
      makeReq(`http://localhost/api/threads/${thread.id}`, "GET", userA),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(getOk.status, 200);
    const patchOk = await threadIdRoute.PATCH(
      makeReq(`http://localhost/api/threads/${thread.id}`, "PATCH", userA, { title: "Alice updated" }),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(patchOk.status, 200);

    // Admin can delete
    const delOk = await threadIdRoute.DELETE(
      makeReq(`http://localhost/api/threads/${thread.id}`, "DELETE", adminHeaders),
      { params: Promise.resolve({ id: thread.id }) },
    );
    assert.equal(delOk.status, 200);
  });

  await check("run isolation: User B cannot list/read/export User A's private run", async () => {
    const runId = await createResearchRun({
      query: "Alice confidential research",
      mode: "live",
      maxSubAgents: 1,
      ownerUserId: "alice",
      role: "viewer",
      visibility: "private",
    });

    await assert.rejects(
      () => getResearchRunById(runId, resolveActorFromHeaders(new Headers(userB))),
      ActorForbiddenError,
    );

    const listB = await runsRoute.GET(makeReq("http://localhost/api/runs", "GET", userB));
    assert.equal(listB.status, 200);
    const bodyB = (await listB.json()) as { runs: Array<{ id: string }> };
    assert.equal(bodyB.runs.some((r) => r.id === runId), false);

    const getB = await runIdRoute.GET(
      makeReq(`http://localhost/api/runs/${runId}`, "GET", userB),
      { params: Promise.resolve({ id: runId }) },
    );
    assert.equal(getB.status, 403);
    await expectAudit("run.read_denied", "viewer");

    const expB = await runExportRoute.GET(
      makeReq(`http://localhost/api/runs/${runId}/export?format=html`, "GET", userB),
      { params: Promise.resolve({ id: runId }) },
    );
    assert.equal(expB.status, 403);
    await expectAudit("run.export_denied", "viewer");

    const listA = await runsRoute.GET(makeReq("http://localhost/api/runs", "GET", userA));
    const bodyA = (await listA.json()) as { runs: Array<{ id: string }> };
    assert.equal(bodyA.runs.some((r) => r.id === runId), true);
  });

  await check("schedule isolation: viewer/product cannot see infra/admin schedule threads or /api/schedules", async () => {
    const schedDenied = await schedulesRoute.GET(
      makeReq("http://localhost/api/schedules", "GET", userA),
    );
    assert.equal(schedDenied.status, 403);

    const infraThread = await createThread({
      title: "Infra nightly brief",
      role: "infra",
      ownerUserId: "system:schedule",
      visibility: "schedule",
      platform: "schedule",
    });
    const adminThread = await createThread({
      title: "Admin security audit",
      role: "admin",
      ownerUserId: "system:schedule",
      visibility: "schedule",
      platform: "schedule",
    });

    const viewerList = await threadsRoute.GET(
      makeReq("http://localhost/api/threads", "GET", userA),
    );
    const viewerIds = ((await viewerList.json()) as { threads: Array<{ id: string }> }).threads.map(
      (t) => t.id,
    );
    assert.equal(viewerIds.includes(infraThread.id), false);
    assert.equal(viewerIds.includes(adminThread.id), false);

    const infraList = await threadsRoute.GET(
      makeReq("http://localhost/api/threads", "GET", infraHeaders),
    );
    const infraIds = ((await infraList.json()) as { threads: Array<{ id: string }> }).threads.map(
      (t) => t.id,
    );
    assert.equal(infraIds.includes(infraThread.id), true);
    assert.equal(infraIds.includes(adminThread.id), false);

    const adminList = await threadsRoute.GET(
      makeReq("http://localhost/api/threads", "GET", adminHeaders),
    );
    const adminIds = ((await adminList.json()) as { threads: Array<{ id: string }> }).threads.map(
      (t) => t.id,
    );
    assert.equal(adminIds.includes(infraThread.id), true);
    assert.equal(adminIds.includes(adminThread.id), true);
  });

  await check("team visibility allows same teamId only; legacy ownerUserId=null fails closed", async () => {
    const teamThread = await createThread({
      title: "Alpha team sync",
      role: "viewer",
      ownerUserId: "alice",
      teamId: "alpha",
      visibility: "team",
    });
    const legacyThread = await createThread({
      title: "Legacy orphan thread",
      role: "viewer",
      ownerUserId: null,
      visibility: "private",
    });

    const a2Res = await threadIdRoute.GET(
      makeReq(`http://localhost/api/threads/${teamThread.id}`, "GET", teamMemberA2),
      { params: Promise.resolve({ id: teamThread.id }) },
    );
    assert.equal(a2Res.status, 200);

    const bobTeamRes = await threadIdRoute.GET(
      makeReq(`http://localhost/api/threads/${teamThread.id}`, "GET", userB),
      { params: Promise.resolve({ id: teamThread.id }) },
    );
    assert.equal(bobTeamRes.status, 403);

    const bobLegacyRes = await threadIdRoute.GET(
      makeReq(`http://localhost/api/threads/${legacyThread.id}`, "GET", userB),
      { params: Promise.resolve({ id: legacyThread.id }) },
    );
    assert.equal(bobLegacyRes.status, 403);
  });

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles after close().
  }

  process.stdout.write(`\nSummary: ${passed}/${passed + failed} IDOR contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
