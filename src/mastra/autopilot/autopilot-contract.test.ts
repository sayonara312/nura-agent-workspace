import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { LifeItemRow } from "@/db/schema";

// Isolate SQLite DB BEFORE importing DB/route modules.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nura-autopilot-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "autopilot.db").replace(/\\/g, "/")}`;
for (const key of [
  "NURA_DEFAULT_ROLE", "NURA_AUTH_PROXY_SECRET", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "TAVILY_API_KEY",
]) delete process.env[key];

// Wednesday 23 Dec 2026, 10:00 in Vietnam.
const NOW = new Date("2026-12-23T03:00:00.000Z");
const vn = (local: string) => new Date(`${local}:00+07:00`).toISOString();
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

async function main() {
  const { parseCapture, foldVietnamese } = await import("./parser");
  const { detectHabits, buildBriefing } = await import("./insights");
  const { approvalStreak, canGrant, runsWithoutAsking } = await import("./trust");
  const service = await import("./service");
  const route = await import("@/app/api/autopilot/route");
  const { client, ensureDbInitialized } = await import("@/db");
  const { listAuditLogs } = await import("@/db/governance-repository");

  await ensureDbInitialized();

  let passed = 0;
  let failed = 0;
  async function check(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      passed += 1;
      process.stdout.write(`PASS | ${name}\n`);
    } catch (err) {
      failed += 1;
      process.stdout.write(`FAIL | ${name} -> ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  const noResearch = async () => {
    throw new Error("research must not start here");
  };
  const reset = () =>
    client.batch(["autopilot_actions", "autopilot_grants", "autopilot_routines", "life_items"].map((t) => `DELETE FROM ${t}`));

  process.stdout.write("\n=== Nura Autopilot Contract Tests ===\n");

  type Expected = [input: string, kind: string, title: string, when: string | null, extra?: { amount?: number; cron?: string; reasons?: string[] }];
  const cases: Expected[] = [
    ["mai 9h họp với Lan", "event", "họp với Lan", "2026-12-24T09:00"],
    ["tối nay 8h gọi cho Mai", "event", "gọi cho Mai", "2026-12-23T20:00"],
    ["20h đọc sách mai", "event", "đọc sách", "2026-12-24T20:00"],
    ["ngay mai 9h hop team", "event", "hop team", "2026-12-24T09:00"],
    ["họp 3h chiều thứ 6 tuần sau", "event", "họp", "2027-01-01T15:00"],
    ["11h tôi gặp khách", "event", "tôi gặp khách", "2026-12-23T11:00"],
    ["chạy bộ 9 giờ rưỡi sáng mai", "event", "chạy bộ", "2026-12-24T09:30"],
    ["họp 14h-15h thứ sáu", "event", "họp", "2026-12-25T14:00"],
    ["30 phút nữa tắt bếp", "event", "tắt bếp", "2026-12-23T10:30"],
    ["họp 3h mai", "event", "họp", "2026-12-24T15:00", { reasons: ["ambiguous_hour"] }],
    ["9h gọi mẹ", "event", "gọi mẹ", "2026-12-24T09:00", { reasons: ["time_passed"] }],
    ["nộp báo cáo 30/12", "task", "nộp báo cáo", "2026-12-30T23:59"],
    ["nộp thuế 5/1", "task", "nộp thuế", "2027-01-05T23:59"],
    ["trả tiền điện 500k ngày mai", "task", "trả tiền điện 500k", "2026-12-24T23:59"],
    ["mua sữa", "task", "mua sữa", null],
    ["mua sách 1tr2", "expense", "mua sách", "2026-12-23T10:00", { amount: 1_200_000 }],
    ["hôm qua ăn phở 50.000đ", "expense", "ăn phở", "2026-12-22T23:59", { amount: 50_000 }],
    ["cà phê 45k", "expense", "cà phê", "2026-12-23T10:00", { amount: 45_000, reasons: ["amount_only"] }],
    ["nhận lương 20tr", "note", "nhận lương 20tr", null],
    ["nghe nhạc", "note", "nghe nhạc", null],
    ["thư từ khách hàng", "note", "thư từ khách hàng", null],
    ["nghiên cứu xu hướng xe điện 2027", "research", "nghiên cứu xu hướng xe điện 2027", null],
    ["nhắc tôi uống thuốc mỗi ngày 21h", "routine", "uống thuốc", null, { cron: "0 21 * * *" }],
    ["họp team 9h30 thứ 2, 4 hàng tuần", "routine", "họp team", null, { cron: "30 9 * * 1,3" }],
    ["đóng tiền nhà ngày 5 hàng tháng", "routine", "đóng tiền nhà", null, { cron: "0 8 5 * *" }],
  ];
  await check(`parser: ${cases.length} Vietnamese phrases give the exact kind, title, time, amount and doubt`, () => {
    for (const [input, kind, title, when, extra] of cases) {
      const [got] = parseCapture(input, NOW);
      assert.deepEqual(
        { kind: got.kind, title: got.title, dueAt: got.dueAt, amount: got.amountVnd, cron: got.cron, reasons: got.reasons },
        {
          kind, title, dueAt: when && vn(when),
          amount: extra?.amount ?? null, cron: extra?.cron ?? null, reasons: extra?.reasons ?? [],
        },
        input,
      );
    }
  });

  await check("parser: 3,000 random phrases always satisfy the payload schema", async () => {
    const { actionPayloadSchema } = await import("./types");
    const { Cron } = await import("croner");
    const words = ["mai", "Mai", "9h", "25h", "31/2", "thứ 8", "thứ 2", "hàng tuần", "mỗi", "ngày", "0k", "45k", "1tr2",
      "99999999999999đ", "999999999999tr", "tối", "tôi", "12h đêm", "nữa", "999 tuần", "|", "😀", "İ", "x".repeat(250), "ngày 31 hàng tháng", "nhắc"];
    let seed = 7;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 3000; i += 1) {
      const text = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => words[Math.floor(rand() * words.length)]).join(" ");
      for (const payload of parseCapture(text, NOW)) {
        const result = actionPayloadSchema.safeParse(payload);
        assert.ok(result.success, `${text.slice(0, 120)} -> ${result.error?.message}`);
        if (payload.kind === "routine") assert.ok(new Cron(payload.cron!).nextRun(), text);
      }
    }
    assert.equal(foldVietnamese("Đêm İ 😀").length, "Đêm İ 😀".length);
  });

  await check("trust: only an unbroken run of human approvals earns, and locked kinds never do", () => {
    const ok = { status: "executed", decidedBy: "human" } as const;
    const auto = { status: "executed", decidedBy: "auto" } as const;
    assert.equal(approvalStreak([ok, auto, ok, { status: "undone", decidedBy: "human" }, ok]), 2);
    assert.equal(approvalStreak([{ status: "rejected", decidedBy: "human" }, ok, ok]), 0);
    assert.equal(canGrant("expense", 4), false);
    assert.equal(canGrant("expense", 5), true);
    for (const kind of ["research", "routine"] as const) {
      assert.equal(canGrant(kind, 999), false);
      assert.equal(runsWithoutAsking(kind, true, []), false);
    }
    assert.equal(runsWithoutAsking("expense", true, ["amount_only"]), false);
  });

  await check("service: ask → earn → grant → act alone → one undo revokes", async () => {
    await reset();
    await assert.rejects(service.setAutonomy("expense", true, NOW), /not earned/);
    for (let i = 0; i < 5; i += 1) {
      assert.deepEqual(await service.captureText(`mua sách ${i + 1}0k`, noResearch, later(i)), { executed: 0, pending: 1 });
      const { pending } = await service.loadSnapshot(later(i));
      await service.approveAction(pending[0].id, noResearch, later(i));
    }
    const earned = await service.loadSnapshot(later(5));
    const expense = earned.trust.find((x) => x.kind === "expense")!;
    assert.equal(expense.level, "ask", "earning must not grant by itself");
    assert.equal(expense.canGrant, true);
    assert.equal(earned.briefing.spentThisMonth, 150_000);

    await service.setAutonomy("expense", true, later(6));
    assert.deepEqual(await service.captureText("mua bút 20k; cà phê 45k", noResearch, later(7)), { executed: 1, pending: 1 });
    const acted = await service.loadSnapshot(later(7));
    assert.equal(acted.activity[0].decidedBy, "auto");
    assert.equal(acted.briefing.spentThisMonth, 170_000);

    await service.undoAction(acted.activity[0].id, later(8));
    const after = await service.loadSnapshot(later(8));
    const demoted = after.trust.find((x) => x.kind === "expense")!;
    assert.deepEqual([demoted.level, demoted.streak, demoted.canGrant], ["ask", 0, false]);
    assert.equal(after.briefing.spentThisMonth, 150_000);
    await assert.rejects(service.undoAction(acted.activity[0].id, later(9)), /cannot be undone/);
  });

  await check("service: concurrent approvals run the effect once; a failed effect stays pending", async () => {
    await reset();
    await service.captureText("nghiên cứu xe điện", noResearch, NOW);
    const [{ id }] = (await service.loadSnapshot(NOW)).pending;
    await assert.rejects(service.approveAction(id, async () => { throw new Error("queue down"); }, NOW), /queue down/);
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 1);
    let started = 0;
    const start = async () => `run-${(started += 1)}`;
    const results = await Promise.allSettled([1, 2, 3].map(() => service.approveAction(id, start, NOW)));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(started, 1);
    const [done] = (await service.loadSnapshot(NOW)).activity;
    assert.equal(done.runId, "run-1");
    await assert.rejects(service.undoAction(id, NOW), /cannot be undone/);
  });

  const item = (title: string, dueAt: string, over: Partial<LifeItemRow> = {}): LifeItemRow => ({
    id: `${title}-${dueAt}`, kind: "event", title, dueAt: vn(dueAt), allDay: false, amountVnd: null,
    status: "done", routineId: null, createdAt: NOW.toISOString(), ...over,
  });

  await check("habits: steady weekly/daily repeats are found, irregular or covered ones are not", () => {
    const items = [
      item("Họp team", "2026-12-07T09:30"), item("họp team", "2026-12-14T09:30"), item("hop team", "2026-12-21T09:30"),
      item("chạy bộ", "2026-12-20T06:00"), item("chạy bộ", "2026-12-21T06:00"), item("chạy bộ", "2026-12-22T06:00"),
      item("khám răng", "2026-12-01T09:00"), item("khám răng", "2026-12-04T09:00"), item("khám răng", "2026-12-20T09:00"),
      item("gọi mẹ", "2026-12-20T20:00"), item("gọi mẹ", "2026-12-21T20:00"),
    ];
    assert.deepEqual(detectHabits(items, []).map((h) => [h.key, h.cron]), [
      ["hop team", "30 9 * * 1"], ["chay bo", "0 6 * * *"],
    ]);
    assert.deepEqual(detectHabits(items, ["Họp Team", "chạy bộ"]), []);
  });

  await check("habits: a declined suggestion never returns; an accepted one runs without duplicates", async () => {
    for (const accept of [false, true]) {
      await reset();
      for (const day of ["hôm nay", "mai", "ngày kia"]) await service.captureText(`20h đọc sách ${day}`, noResearch, NOW);
      for (const p of (await service.loadSnapshot(NOW)).pending) await service.approveAction(p.id, noResearch, NOW);
      const [suggestion] = (await service.loadSnapshot(NOW)).pending;
      assert.equal(suggestion.source, "habit");
      assert.equal(suggestion.payload.cron, "0 20 * * *");
      if (!accept) {
        await service.rejectAction(suggestion.id, NOW);
        assert.equal((await service.loadSnapshot(later(60))).pending.length, 0);
        continue;
      }
      await service.approveAction(suggestion.id, noResearch, NOW);
      const sameEvening = (await service.loadSnapshot(NOW)).agenda.filter((x) => x.dueAt === vn("2026-12-23T20:00"));
      assert.equal(sameEvening.length, 1, "a routine must not duplicate an item entered by hand");
      const fifthDay = later(5 * 86_400);
      await Promise.all([service.loadSnapshot(fifthDay), service.loadSnapshot(fifthDay)]);
      const made = (await service.loadSnapshot(fifthDay)).agenda.filter((x) => x.routineId);
      assert.deepEqual(made.map((x) => x.dueAt), [vn("2026-12-27T20:00"), vn("2026-12-28T20:00")]);
      await service.undoAction(suggestion.id, fifthDay);
      const stopped = await service.loadSnapshot(fifthDay);
      assert.equal(stopped.routines.length, 0);
      assert.deepEqual(stopped.agenda.filter((x) => x.routineId).map((x) => x.dueAt), [vn("2026-12-27T20:00")]);
    }
  });

  await check("briefing: clash beats overdue beats next, and months compare day for day", () => {
    const open = { status: "open" } as const;
    const next = item("khám răng", "2026-12-24T09:00", open);
    const late = item("nộp báo cáo", "2026-12-22T09:00", open);
    const clash = item("họp", "2026-12-24T09:15", open);
    assert.equal(buildBriefing([], NOW).focus.type, "clear");
    assert.equal(buildBriefing([next], NOW).focus.type, "next");
    assert.equal(buildBriefing([next, late], NOW).focus.type, "overdue");
    assert.equal(buildBriefing([next, late, clash], NOW).focus.type, "conflict");
    const spend = (dueAt: string, amountVnd: number) => item("x", dueAt, { kind: "expense", amountVnd });
    const money = buildBriefing(
      [spend("2026-12-01T00:00", 1), spend("2026-11-01T00:00", 10), spend("2026-11-23T23:00", 100), spend("2026-11-24T00:00", 1000), spend("2026-10-31T23:59", 9)],
      NOW,
    );
    assert.deepEqual([money.spentThisMonth, money.spentLastMonthToDate], [1, 110]);
  });

  const call = (method: "GET" | "POST", role: string, body?: unknown) => {
    const request = new NextRequest("http://localhost/api/autopilot", {
      method,
      headers: { "x-nura-role": role, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return method === "GET" ? route.GET(request) : route.POST(request);
  };

  await check("API: roles without canDecideApprovals can neither read nor write", async () => {
    for (const role of ["viewer", "product"]) {
      assert.equal((await call("GET", role)).status, 403);
      assert.equal((await call("POST", role, { action: "capture", text: "mua sữa" })).status, 403);
    }
  });

  await check("API: secrets are redacted before storage and personal text stays out of the audit log", async () => {
    await reset();
    const secret = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
    const res = await call("POST", "admin", { action: "capture", text: `mua quà bí mật ${secret}` });
    assert.equal(res.status, 200);
    assert.equal((await res.text()).includes(secret), false);
    const stored = await client.execute("SELECT payload_json FROM autopilot_actions");
    assert.equal(JSON.stringify(stored.rows).includes(secret), false);
    assert.equal(JSON.stringify(await listAuditLogs(50)).includes("quà bí mật"), false);
  });

  await check("API: research keeps the live-key and prompt-leak gates and stays pending when refused", async () => {
    await reset();
    await call("POST", "admin", { action: "capture", text: "nghiên cứu xe điện" });
    const { pending } = (await (await call("GET", "admin")).json()) as { pending: Array<{ id: string }> };
    const refused = await call("POST", "admin", { action: "approve", id: pending[0].id });
    assert.equal(refused.status, 503);
    assert.equal((await service.loadSnapshot()).pending.length, 1);
  });

  await check("API: forged autonomy, oversized batches and unknown commands are refused", async () => {
    await reset();
    assert.equal((await call("POST", "admin", { action: "set_autonomy", kind: "expense", auto: true })).status, 409);
    assert.equal((await call("POST", "admin", { action: "capture", text: "mua sữa\n".repeat(21) })).status, 400);
    assert.equal((await call("POST", "admin", { action: "capture", text: " ; " })).status, 400);
    assert.equal((await call("POST", "admin", { action: "drop" })).status, 400);
    assert.equal((await client.execute("SELECT id FROM autopilot_actions")).rows.length, 0);
  });

  client.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.stdout.write(`\nSummary: ${passed}/${passed + failed} autopilot contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
