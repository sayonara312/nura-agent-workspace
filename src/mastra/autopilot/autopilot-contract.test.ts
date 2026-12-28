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
  const counts = (r: { executed: number; pending: number }) => [r.executed, r.pending];
  const reset = () => {
    delete (globalThis as { __nuraFocus?: unknown }).__nuraFocus;
    return client.batch(["autopilot_actions", "autopilot_grants", "autopilot_routines", "life_items", "autopilot_deliveries", "autopilot_phrases", "autopilot_memory"].map((t) => `DELETE FROM ${t}`));
  };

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

  await check("parser: a date right after the hour is not read as minutes", () => {
    for (const [text, dueAt] of [
      ["họp ở FPT 9h 25/12", "2026-12-25T09:00"],
      ["họp ở FPT 9h 25 tháng 12", "2026-12-25T09:00"],
      ["họp ở FPT 9h25 ngày 25/12", "2026-12-25T09:25"],
      ["họp ở FPT 9h 25 mai", "2026-12-24T09:25"],
    ]) {
      const [p] = parseCapture(text, NOW);
      assert.deepEqual([p.title, p.dueAt], ["họp ở FPT", vn(dueAt)], text);
    }
    for (const text of ["khám răng 6 tháng 1 lần", "tiết kiệm 3 tháng 10 triệu"]) {
      assert.ok(!parseCapture(text, NOW)[0].allDay, `${text}: a duration is not a date`);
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

  await check("before understanding: cancel, change, question, condition and hearsay never run unasked", async () => {
    const unsafe = [
      "huỷ họp với Lan 9h mai", "hủy họp 9h mai", "huy hop voi Lan 9h mai", "đừng nhắc uống thuốc mỗi ngày nữa",
      "dời họp với Lan sang 10h mai", "không mua sữa nữa", "tháng này tiêu bao nhiêu?", "nếu mai mưa thì đừng chạy bộ 9h",
      "hôm qua Lan nói sẽ trả 500k", "đổi lịch họp mai sang 10h",
    ];
    for (const text of unsafe) {
      const [got] = parseCapture(text, NOW);
      assert.ok(got.reasons.includes("not_new"), text);
      assert.equal(got.title, text);
      assert.equal(runsWithoutAsking(got.kind, true, got.reasons), false);
    }
    for (const text of ["mai 9h họp với Lan", "dùng thuốc lúc 9h mai", "đổi dầu xe sáng mai", "mua sách 120k", "hop team 9h mai"]) {
      assert.equal(parseCapture(text, NOW)[0].reasons.length, 0, text);
    }
  });

  await check("trust: only an unbroken run of human approvals earns, and locked kinds never do", () => {
    const ok = { status: "executed", decidedBy: "human" } as const;
    const auto = { status: "executed", decidedBy: "auto" } as const;
    assert.equal(approvalStreak([ok, auto, ok, { status: "undone", decidedBy: "human" }, ok]), 2);
    assert.equal(approvalStreak([{ status: "rejected", decidedBy: "human" }, ok, ok]), 0);
    assert.equal(canGrant("expense", 4), false);
    assert.equal(canGrant("expense", 5), true);
    for (const kind of ["research", "routine", "change", "memory"] as const) {
      assert.equal(canGrant(kind, 999), false);
      assert.equal(runsWithoutAsking(kind, true, []), false);
    }
    assert.equal(runsWithoutAsking("expense", true, ["amount_only"]), false);
  });

  await check("service: ask → earn → grant → act alone → one undo revokes", async () => {
    await reset();
    await assert.rejects(service.setAutonomy("expense", true, NOW), /not earned/);
    for (let i = 0; i < 5; i += 1) {
      assert.deepEqual(counts(await service.captureText(`mua sách ${i + 1}0k`, noResearch, later(i))), [0, 1]);
      const { pending } = await service.loadSnapshot(later(i));
      await service.approveAction(pending[0].id, noResearch, later(i));
    }
    const earned = await service.loadSnapshot(later(5));
    const expense = earned.trust.find((x) => x.kind === "expense")!;
    assert.equal(expense.level, "ask", "earning must not grant by itself");
    assert.equal(expense.canGrant, true);
    assert.equal(earned.briefing.spentThisMonth, 150_000);

    await service.setAutonomy("expense", true, later(6));
    assert.deepEqual(counts(await service.captureText("mua bút 20k; cà phê 45k", noResearch, later(7))), [1, 1]);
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
    status: "done", routineId: null, doneAt: null, postponedCount: 0, createdAt: NOW.toISOString(), ...over,
  });

  await check("habits: steady weekly/daily repeats are found, irregular or covered ones are not", () => {
    const items = [
      item("Họp team", "2026-12-07T09:30"), item("họp team", "2026-12-14T09:30"), item("hop team", "2026-12-21T09:30"),
      item("chạy bộ", "2026-12-20T06:00"), item("chạy bộ", "2026-12-21T06:00"), item("chạy bộ", "2026-12-22T06:00"),
      item("khám răng", "2026-12-01T09:00"), item("khám răng", "2026-12-04T09:00"), item("khám răng", "2026-12-20T09:00"),
      item("gọi mẹ", "2026-12-20T20:00"), item("gọi mẹ", "2026-12-21T20:00"),
    ];
    assert.deepEqual(detectHabits(items, [], NOW).map((h) => [h.key, h.cron]), [
      ["hop team", "30 9 * * 1"], ["chay bo", "0 6 * * *"],
    ]);
    assert.deepEqual(detectHabits(items, ["Họp Team", "chạy bộ"], NOW), []);
    assert.deepEqual(detectHabits(items, [], new Date(vn("2027-01-20T09:00"))), [], "a habit that stopped is not suggested");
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
      assert.deepEqual(made.map((x) => x.dueAt), [vn("2026-12-28T20:00")], "yesterday's missed one is closed");
      await service.undoAction(suggestion.id, fifthDay);
      const stopped = await service.loadSnapshot(fifthDay);
      assert.equal(stopped.routines.length, 0);
      assert.deepEqual(stopped.agenda.filter((x) => x.routineId), []);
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

  // --- Telegram companion: a fake Bot API records every call ---------------
  const OWNER = 4242;
  const TOKEN = "777000:fake-token-for-contract-test";
  type Sent = { method: string; body: { chat_id?: number; text?: string; reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } } };
  async function companion(ownerId: number | null = OWNER, startResearch: (q: string) => Promise<string> = noResearch) {
    const { TelegramCompanion } = await import("./companion");
    const sent: Sent[] = [];
    const state = { down: false, update: 1 };
    const fetchImpl = (async (url: string, init: { body: string }) => {
      if (state.down) throw new Error(`connect failed ${url}`);
      sent.push({ method: String(url).split("/").pop()!, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: [] }));
    }) as unknown as typeof fetch;
    const bot = new TelegramCompanion({ token: TOKEN, ownerId, fetchImpl, startResearch });
    const say = (text: string, now = NOW, from = OWNER, type = "private") =>
      bot.handle({ update_id: state.update++, message: { message_id: 1, text, chat: { id: from, type }, from: { id: OWNER } } }, now);
    const tap = (label: string, now = NOW, from = OWNER) => {
      const last = sent.filter((s) => s.body.reply_markup).at(-1)!;
      const button = last.body.reply_markup!.inline_keyboard.flat().find((b) => b.text.includes(label));
      assert.ok(button, `no button "${label}"`);
      assert.ok(Buffer.byteLength(button.callback_data) <= 64, "Telegram allows 64 bytes");
      return bot.handle(
        { update_id: state.update++, callback_query: { id: "q", from: { id: from }, data: button.callback_data,
          message: { message_id: 1, text: last.body.text, chat: { id: OWNER, type: "private" }, reply_markup: last.body.reply_markup } } },
        now,
      );
    };
    return { bot, sent, state, say, tap, texts: () => sent.filter((s) => s.method === "sendMessage").map((s) => s.body.text!) };
  }

  await check("companion: strangers and groups get silence; setup mode only tells the chat ID", async () => {
    await reset();
    const c = await companion();
    await c.say("mua sữa", NOW, 999);
    await c.say("mua sữa", NOW, OWNER, "group");
    await c.say("mua sữa");
    const before = c.sent.length;
    await c.tap("mua sữa", NOW, 999);
    assert.equal(c.sent.length, before);
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 1);
    const setup = await companion(null);
    await setup.say("mua sữa");
    await setup.say("/start");
    assert.equal(setup.texts().length, 1);
    assert.match(setup.texts()[0], /4242/);
    const { resolveCompanionOptions } = await import("./companion");
    assert.equal(resolveCompanionOptions({}), null);
    assert.throws(() => resolveCompanionOptions({ NURA_AUTOPILOT_TELEGRAM_TOKEN: "x", NURA_AUTOPILOT_TELEGRAM_CHAT_ID: "-100123" }), /private chat/);
  });

  await check("companion: capture, approve, earn, grant, act alone and undo, all from chat", async () => {
    await reset();
    const c = await companion();
    for (let i = 0; i < 5; i += 1) {
      await c.say(`mua sách ${i + 1}0k`, later(i * 2));
      await c.tap("mua sách", later(i * 2 + 1));
    }
    assert.match(c.texts().at(-1)!, /5 lần liên tiếp/);
    await c.tap("Cho phép tự làm", later(20));
    await c.say("mua bút 20k", later(21));
    assert.match(c.texts().at(-1)!, /^Đã làm:\n✓ mua bút/);
    await c.tap("Hoàn tác", later(22));
    const snapshot = await service.loadSnapshot(later(23));
    assert.equal(snapshot.trust.find((x) => x.kind === "expense")!.level, "ask");
    assert.equal(snapshot.briefing.spentThisMonth, 150_000);
  });

  await check("companion: deciding one proposal keeps the buttons of the others", async () => {
    await reset();
    const c = await companion();
    await c.say("mua sữa; gọi mẹ");
    await c.tap("mua sữa");
    const edit = c.sent.find((s) => s.method === "editMessageText")!;
    assert.deepEqual(edit.body.reply_markup!.inline_keyboard.map((r) => r[0].text), ["↩ Hoàn tác: mua sữa", "✓ gọi mẹ"]);
  });

  await check("companion: a redelivered update is handled once", async () => {
    await reset();
    const c = await companion();
    await c.say("mua sữa");
    c.state.update = 1;
    await c.say("mua sữa");
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 1);
  });

  await check("companion: one reminder per time, retried after an outage, again after a snooze", async () => {
    await reset();
    const c = await companion();
    await c.say("10h30 họp với Lan");
    await c.tap("họp với Lan");
    const reminders = () => c.texts().filter((x) => x.startsWith("⏰")).length;
    await c.bot.speakIfNeeded(later(15 * 60));
    assert.equal(reminders(), 0, "15 minutes early is too early");
    c.state.down = true;
    await assert.rejects(c.bot.speakIfNeeded(later(21 * 60)), (err: Error) => !err.message.includes(TOKEN));
    c.state.down = false;
    const other = await companion();
    await Promise.all([c.bot.speakIfNeeded(later(22 * 60)), other.bot.speakIfNeeded(later(22 * 60))]);
    assert.equal(reminders() + other.texts().filter((x) => x.startsWith("⏰")).length, 1);
    if (reminders() === 0) return assert.fail("first bot should win in this order");
    await c.tap("Hoãn", later(25 * 60));
    await c.bot.speakIfNeeded(later(30 * 60));
    assert.equal(reminders(), 1);
    await c.bot.speakIfNeeded(later(46 * 60));
    assert.equal(reminders(), 2);
    await c.tap("Xong", later(47 * 60));
    assert.equal((await service.loadSnapshot(later(48 * 60))).agenda.length, 0);
  });

  await check("companion: morning note, evening close and one tap to move the rest to tomorrow", async () => {
    await reset();
    const at = (local: string) => new Date(vn(local));
    const c = await companion();
    await c.say("nộp báo cáo hôm nay; 23h xem phim; mua cơm 40k", at("2026-12-23T06:00"));
    for (const label of ["nộp báo cáo", "xem phim", "mua cơm"]) {
      const { pending } = await service.loadSnapshot(at("2026-12-23T06:01"));
      await service.approveAction(pending.find((p) => p.payload.title === label)!.id, noResearch, at("2026-12-23T06:01"));
    }
    await c.bot.speakIfNeeded(at("2026-12-23T07:00"));
    await c.bot.speakIfNeeded(at("2026-12-23T08:00"));
    assert.equal(c.texts().filter((x) => x.startsWith("Chào buổi sáng")).length, 1);
    await c.bot.speakIfNeeded(at("2026-12-23T21:00"));
    assert.equal(c.texts().at(-1), "Khép lại hôm nay:\nChi 40.000đ\nCòn lại:\n• nộp báo cáo");
    await c.tap("Dời hết", at("2026-12-23T21:05"));
    const { agenda } = await service.loadSnapshot(at("2026-12-23T21:06"));
    assert.deepEqual(agenda.map((i) => [i.title, i.dueAt]), [["xem phim", vn("2026-12-23T23:00")], ["nộp báo cáo", vn("2026-12-24T23:59")]]);
  });

  await check("companion: a finished research run is reported once, a refused one stays pending", async () => {
    await reset();
    const repo = await import("@/db/repository");
    const refused = await companion(OWNER, (q) => import("./start-research").then((m) => m.startAutopilotResearch(q, { role: "infra", userId: String(OWNER), source: "telegram" })));
    await refused.say("nghiên cứu xe điện");
    await refused.tap("nghiên cứu xe điện");
    assert.match(String(refused.sent.at(-1)!.body.text), /thiếu API key/);
    const c = await companion(OWNER, (query) => repo.createResearchRun({ query, mode: "live", maxSubAgents: 1 }));
    const [{ id }] = (await service.loadSnapshot(NOW)).pending;
    await service.approveAction(id, (query) => repo.createResearchRun({ query, mode: "live", maxSubAgents: 1 }), NOW);
    await c.bot.speakIfNeeded(NOW);
    assert.equal(c.texts().filter((x) => x.includes("Nghiên cứu")).length, 0);
    const [{ runId }] = (await service.loadSnapshot(NOW)).activity;
    await repo.updateRunCheckpoint(runId!, { status: "failed", errorMessage: "x" });
    await c.bot.speakIfNeeded(NOW);
    await c.bot.speakIfNeeded(NOW);
    assert.equal(c.texts().filter((x) => x.includes("Nghiên cứu chưa thành công")).length, 1);
  });

  await check("stuck: the slot follows the user's own finishing hour and avoids clashes", async () => {
    const { productiveHour, findSlot } = await import("./insights");
    const at = (hour: string, n: number) => Array.from({ length: n }, (_, i) => vn(`2026-12-1${i}T${hour}:20`));
    assert.equal(productiveHour(at("15", 4)), null, "4 completions prove nothing");
    assert.equal(productiveHour([...at("15", 4), ...at("09", 2), ...at("02", 9)]), 15, "night hours never count");
    assert.equal(findSlot(15, [], NOW), vn("2026-12-23T15:00"));
    assert.equal(findSlot(10, [], NOW), vn("2026-12-23T11:00"), "10:00 is now, so the next hour");
    assert.equal(findSlot(15, [vn("2026-12-23T15:30")], NOW), vn("2026-12-23T14:00"));
    assert.equal(findSlot(8, [], NOW), vn("2026-12-24T08:00"));
  });

  await check("stuck: three postponements surface an item; scheduling resets it, dropping is reversible", async () => {
    await reset();
    const c = await companion();
    await service.captureText("nộp báo cáo hôm nay; dọn tủ", noResearch, NOW);
    for (const p of (await service.loadSnapshot(NOW)).pending) await service.approveAction(p.id, noResearch, NOW);
    const today = Math.floor((NOW.getTime() + 7 * 3_600_000) / 86_400_000);
    const night = (i: number) => new Date(vn("2026-12-23T22:00")).getTime() + i * 86_400_000;
    for (let i = 0; i < 2; i += 1) assert.equal(await service.postponeOpenItems(today + i, new Date(night(i))), 1);
    assert.equal((await service.loadSnapshot(new Date(night(1)))).stuck.length, 0);
    assert.equal(await service.postponeOpenItems(today + 2, new Date(night(2))), 1);

    const morning = new Date(vn("2026-12-26T08:30"));
    const { stuck, slot } = await service.loadSnapshot(morning);
    assert.deepEqual(stuck.map((s) => [s.title, s.reason, s.count]), [["nộp báo cáo", "postponed", 3]]);
    assert.deepEqual(slot, { at: vn("2026-12-26T09:00"), learned: false });
    const nudges = () => c.texts().filter((x) => x.includes("bỏ hẳn")).length;
    await c.bot.speakIfNeeded(morning);
    await c.bot.speakIfNeeded(morning);
    assert.equal(nudges(), 1);
    await c.tap("Xếp 09:00", morning);
    const moved = (await service.loadSnapshot(morning)).agenda.find((x) => x.title === "nộp báo cáo")!;
    assert.deepEqual([moved.dueAt, moved.allDay, moved.postponedCount], [vn("2026-12-26T09:00"), false, 0]);

    const nextDay = new Date(vn("2026-12-27T12:00"));
    await c.bot.speakIfNeeded(nextDay);
    assert.equal(nudges(), 2);
    assert.match(c.texts().filter((x) => x.includes("bỏ hẳn")).at(-1)!, /dọn tủ/);
    await c.tap("Bỏ hẳn", nextDay);
    assert.equal((await service.loadSnapshot(nextDay)).agenda.some((x) => x.title === "dọn tủ"), false);
    await c.bot.speakIfNeeded(new Date(vn("2026-12-28T12:00")));
    assert.equal(nudges(), 2);
    const edited = c.sent.filter((s) => s.method === "editMessageText").at(-1)!;
    const restore = edited.body.reply_markup!.inline_keyboard.flat().find((b) => b.text === "↩ Lấy lại")!;
    assert.ok(restore);
    await service.setItemDone(restore.callback_data.slice(2), false, nextDay);
    assert.equal((await service.loadSnapshot(nextDay)).agenda.some((x) => x.title === "dọn tủ"), true);
  });

  await check("upgrade: a life_items table from the previous version gains the new columns", async () => {
    const { createClient } = await import("@libsql/client");
    const url = `file:${path.join(tempDir, "old.db").replace(/\\/g, "/")}`;
    const old = createClient({ url });
    await old.execute("CREATE TABLE life_items (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT, all_day INTEGER NOT NULL, amount_vnd INTEGER, status TEXT NOT NULL, routine_id TEXT, created_at TEXT NOT NULL)");
    await old.execute("INSERT INTO life_items VALUES ('a','task','mua sữa',NULL,0,NULL,'open',NULL,'2026-12-01T00:00:00.000Z')");
    old.close();
    const { execFileSync } = await import("node:child_process");
    const script = 'import("@/db").then(async (m) => { await m.ensureDbInitialized(); const r = await m.client.execute("SELECT postponed_count, done_at FROM life_items"); console.log(JSON.stringify(r.rows[0])); process.exit(0); });';
    // Run through node: on Windows node_modules/.bin/tsx is a .cmd shim that execFile cannot start.
    const tsx = path.join(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    const out = execFileSync(process.execPath, [tsx, "-e", script], { env: { ...process.env, DATABASE_URL: url }, encoding: "utf8" });
    assert.deepEqual(JSON.parse(out), { postponed_count: 0, done_at: null });
  });

  /** Creates items through the normal path, all approved. */
  async function seedItems(text: string) {
    await reset();
    for (const a of (await service.captureText(text, noResearch, NOW)).actions) await service.approveAction(a.id, noResearch, NOW);
  }
  const agenda = async () => (await service.loadSnapshot(NOW)).agenda.map((i) => [i.title, i.dueAt]);

  await check("change: move, cancel and done find the real item, wait for approval and undo exactly", async () => {
    const start = [["họp với Lan", vn("2026-12-24T09:00")], ["nộp báo cáo", vn("2026-12-25T23:59")], ["mua sữa", null]];
    const expected: Array<[string, unknown[][]]> = [
      ["dời họp với Lan sang 10h", [["họp với Lan", vn("2026-12-24T10:00")], start[1], start[2]]],
      ["doi hop voi Lan sang thu 6", [["họp với Lan", vn("2026-12-25T09:00")], start[1], start[2]]],
      ["dời họp sang tuần sau", [start[1], ["họp với Lan", vn("2026-12-31T09:00")], start[2]]],
      ["dời mua sữa sang 15h chiều mai", [start[0], ["mua sữa", vn("2026-12-24T15:00")], start[1]]],
      ["huỷ họp với Lan 9h mai", [start[1], start[2]]],
      ["hủy lịch 9h mai", [start[1], start[2]]],
      ["không mua sữa nữa", [start[0], start[1]]],
      ["mua sữa xong rồi", [start[0], start[1]]],
      ["xong nộp báo cáo", [start[0], start[2]]],
    ];
    for (const [text, after] of expected) {
      await seedItems("mai 9h họp với Lan; nộp báo cáo 25/12; mua sữa");
      const { actions } = await service.captureText(text, noResearch, NOW);
      assert.deepEqual(actions.map((x) => [x.kind, x.status]), [["change", "pending"]], text);
      assert.deepEqual(await agenda(), start, `${text}: nothing may change before approval`);
      await service.approveAction(actions[0].id, noResearch, later(1));
      assert.deepEqual(await agenda(), after, text);
      await service.undoAction(actions[0].id, later(2));
      assert.deepEqual(await agenda(), start, `${text}: undo`);
    }
  });

  await check("change: ambiguous sentences offer alternatives and choosing one closes the rest", async () => {
    await seedItems("mai 9h họp với Lan; mai 14h họp với Nam");
    const c = await companion();
    await c.say("huỷ họp");
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 2);
    await c.tap("họp với Nam");
    assert.deepEqual(await agenda(), [["họp với Lan", vn("2026-12-24T09:00")]]);
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 0);
    const edit = c.sent.filter((s) => s.method === "editMessageText").at(-1)!;
    assert.deepEqual(edit.body.reply_markup!.inline_keyboard.map((r) => r.length), [1], "only undo is left");
  });

  await check("change: a routine can be skipped once or stopped for good", async () => {
    await seedItems("uống thuốc mỗi ngày 21h");
    const today = await service.captureText("huỷ uống thuốc hôm nay", noResearch, NOW);
    assert.deepEqual(today.actions.map((x) => x.payload.change?.target), ["item"]);
    await service.approveAction(today.actions[0].id, noResearch, NOW);
    assert.deepEqual(await agenda(), [], "a skipped occurrence must not come back");
    const stop = await service.captureText("đừng nhắc uống thuốc nữa", noResearch, NOW);
    assert.deepEqual(stop.actions.map((x) => x.payload.change?.target), ["routine"]);
    await service.approveAction(stop.actions[0].id, noResearch, NOW);
    assert.equal((await service.loadSnapshot(NOW)).routines.length, 0);
    await service.undoAction(stop.actions[0].id, NOW);
    assert.equal((await service.loadSnapshot(NOW)).routines[0].cronExpression, "0 21 * * *");
  });

  await check("change: a stale proposal is refused, and a sentence with no match still asks", async () => {
    await seedItems("mai 9h họp với Lan");
    const [cancel] = (await service.captureText("huỷ họp với Lan", noResearch, NOW)).actions;
    const [move] = (await service.captureText("dời họp với Lan sang 10h", noResearch, NOW)).actions;
    await service.approveAction(move.id, noResearch, NOW);
    await assert.rejects(service.approveAction(cancel.id, noResearch, NOW), /changed since/);
    assert.deepEqual(await agenda(), [["họp với Lan", vn("2026-12-24T10:00")]]);
    const [none] = (await service.captureText("huỷ khám răng", noResearch, NOW)).actions;
    assert.deepEqual([none.status, none.payload.reasons], ["pending", ["not_new"]]);
    for (const text of ["chuyển tiền cho mẹ vào sáng mai", "bỏ rác", "đổi dầu xe sáng mai"]) {
      const [made] = (await service.captureText(text, noResearch, NOW)).actions;
      assert.notEqual(made.kind, "change", text);
    }
  });

  await check("undo: never overwrites something newer, over 40 random histories", async () => {
    const run = async (text: string, now: Date) => {
      const [a] = (await service.captureText(text, noResearch, now)).actions;
      await service.approveAction(a.id, noResearch, now);
      return a.id;
    };
    const state = async () =>
      JSON.stringify([
        (await client.execute("SELECT id, status, due_at, all_day, postponed_count, done_at FROM life_items ORDER BY id")).rows,
        (await client.execute("SELECT id, title, cron_expression, created_at FROM autopilot_routines ORDER BY id")).rows,
      ]);
    let seed = 11;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 40; round += 1) {
      await seedItems("mai 9h họp với Lan");
      let t = 10;
      const stack: Array<{ id: string; before: string }> = [];
      let open = true;
      for (let step = 0; step < 4 && open; step += 1) {
        const before = await state();
        const op = rand(4);
        const text = op < 2 ? `dời họp với Lan sang ${10 + step}h` : op === 2 ? "huỷ họp với Lan" : "họp với Lan xong rồi";
        stack.push({ id: await run(text, later((t += 1))), before });
        open = op < 2;
      }
      // Any older change is refused and changes nothing; newest-first restores each state exactly.
      const final = await state();
      for (const { id } of stack.slice(0, -1)) {
        await assert.rejects(service.undoAction(id, later((t += 1))), /changed again/);
        assert.equal(await state(), final);
      }
      for (const { id, before } of stack.reverse()) {
        await service.undoAction(id, later((t += 1)));
        assert.equal(await state(), before);
      }
    }
    await seedItems("uống thuốc mỗi ngày 21h");
    const [{ id: routine }] = (await service.loadSnapshot(NOW)).routines;
    const stopped = await run("đừng nhắc uống thuốc nữa", later(1));
    await service.undoAction(routine, later(2));
    await assert.rejects(service.undoAction(stopped, later(3)), /changed again/);
    assert.equal((await service.loadSnapshot(later(3))).routines.length, 0);
  });

  await check("questions: answered from the data, creating nothing", async () => {
    await seedItems("mua sách 120k; uống cà phê 45k; hôm qua uống cà phê 30k; mai 14h họp với Lan; nộp báo cáo 25/12; họp tuần 9h thứ 6 hàng tuần");
    const expected: Array<[string, RegExp]> = [
      ["tháng này tiêu bao nhiêu?", /^Tháng này bạn đã chi 195\.000đ, 3 khoản\. Lớn nhất: mua sách 120\.000đ/],
      ["hom nay chi bao nhieu", /^Hôm nay bạn đã chi 165\.000đ/],
      ["tuần này tiêu bao nhiêu cho cà phê?", /^Tuần này bạn đã chi 75\.000đ khớp với “cà phê”, 2 khoản/],
      ["tháng trước tiêu bao nhiêu?", /chưa ghi khoản chi nào/],
      ["chiều mai rảnh không?", /^Mai, buổi chiều có 1 việc: 14:00 mai họp với Lan/],
      ["sáng mai rảnh không", /đang trống/],
      ["thứ 6 có gì?", /^Ngày 25\/12 có 2 việc: 09:00 T6 25\/12 họp tuần; T6 25\/12 nộp báo cáo/],
      ["họp với Lan khi nào?", /^họp với Lan: 14:00 mai/],
      ["khám răng khi nào?", /không thấy việc nào khớp/],
    ];
    for (const [text, reply] of expected) {
      const result = await service.captureText(text, noResearch, NOW);
      assert.equal(result.actions.length, 0, text);
      assert.match(result.answers[0], reply, text);
    }
    for (const text of ["năm nay tiêu bao nhiêu?", "tháng 3 tiêu bao nhiêu?", "nếu mai rảnh không thì đi chơi", "nghiên cứu khi nào nên mua nhà", "hỏi mẹ mai rảnh không"]) {
      const result = await service.captureText(text, noResearch, NOW);
      assert.deepEqual([result.answers.length, result.actions[0].status], [0, "pending"], text);
    }
    const c = await companion();
    await c.say("chiều mai rảnh không?");
    assert.equal(c.texts().length, 1);
  });

  const { convene, isQuiet } = await import("./specialists");
  type Ctx = Parameters<typeof convene>[0];
  const open = { status: "open" } as const;
  const ctx = (items: LifeItemRow[], notes: LifeItemRow[] = []): Ctx => ({ now: NOW, items, notes, routines: [], plans: new Map(), offeredAt: [], offeredFor: new Set(), slot: vn("2026-12-24T09:00") });
  const past = { kind: "expense", amountVnd: 5_000_000 } as const;
  const scenes: Record<string, { speaks: Ctx; silent: Ctx; proposes: unknown[] }> = {
    prep: {
      speaks: ctx([item("phỏng vấn ở FPT", "2026-12-25T09:00", open)]),
      silent: ctx([item("phỏng vấn ở FPT", "2026-12-25T09:00", open), item("chuẩn bị: phỏng vấn ở FPT", "2026-12-24T20:00", open), item("thi thoảng gọi mẹ", "2026-12-25T10:00", open)]),
      proposes: ["event", "chuẩn bị: phỏng vấn ở FPT", vn("2026-12-24T20:00"), null],
    },
    energy: {
      speaks: ctx([8, 9, 11, 14, 16].map((h) => item(`việc ${h}`, `2026-12-24T${String(h).padStart(2, "0")}:00`, open))),
      silent: ctx([8, 9, 11, 14].map((h) => item(`việc ${h}`, `2026-12-24T${String(h).padStart(2, "0")}:00`, open))),
      proposes: ["change", "việc 16", vn("2026-12-25T16:00"), null],
    },
    money: {
      speaks: ctx([item("tiền nhà", "2026-10-05T09:00", past), item("Tiền nhà", "2026-11-06T09:00", past)]),
      silent: ctx([item("tiền nhà", "2026-10-05T09:00", past), item("tiền nhà", "2026-11-25T09:00", past), item("phở", "2026-11-05T09:00", past), item("phở", "2026-11-06T09:00", past), item("phở", "2026-10-05T09:00", past)]),
      proposes: ["routine", "Tiền nhà", null, "0 8 5 * *"],
    },
    family: {
      speaks: ctx([item("sinh nhật mẹ", "2027-01-03T23:59", { ...open, kind: "task", allDay: true })]),
      silent: ctx([item("giỗ ông nội", "2027-01-03T23:59", { ...open, kind: "task", allDay: true }), item("mua quà", "2027-01-03T09:00", open)]),
      proposes: ["routine", "chuẩn bị sinh nhật mẹ (3/1)", null, "0 8 27 12 *"],
    },
    health: {
      speaks: ctx(["2026-12-19T23:30", "2026-12-21T01:30", "2026-12-22T23:10"].map((t) => item(`xong ${t}`, t, { doneAt: vn(t) }))),
      // 23:30 and 01:30 of the same night count once.
      silent: ctx(["2026-12-19T23:30", "2026-12-20T01:30", "2026-12-22T23:10", "2026-12-21T22:30", "2026-12-10T23:30"].map((t) => item(`xong ${t}`, t, { doneAt: vn(t) }))),
      proposes: ["event", "nghỉ sớm", vn("2026-12-23T22:00"), null],
    },
    learning: {
      speaks: ctx([item("học từ vựng bài 3", "2026-12-18T20:00"), item("ôn lại: từ vựng bài 3", "2026-12-20T20:00")]),
      silent: ctx([
        item("học từ vựng bài 3", "2026-12-18T20:00"), item("ôn lại: từ vựng bài 3", "2026-12-21T20:00"),
        item("học ngữ pháp bài 1", "2026-12-18T20:00"), item("ôn lại: ngữ pháp bài 1", "2026-12-24T20:00", open),
        item("học phí kỳ hai", "2026-12-18T20:00"), item("học đàn guitar", "2026-12-18T20:00", { kind: "expense" }),
      ]),
      proposes: ["event", "ôn lại: từ vựng bài 3", vn("2026-12-24T09:00"), null],
    },
    people: {
      speaks: ctx([item("họp với Lan", "2026-11-01T09:00"), item("gọi Lan", "2026-11-08T09:00"), item("ăn trưa với Lan", "2026-11-15T09:00")]),
      silent: ctx([item("họp với Lan", "2026-11-01T09:00"), item("gọi Lan", "2026-11-08T09:00"), item("gặp Lan", "2026-11-15T09:00"), item("gọi Lan", "2026-12-30T09:00", open), item("với tay lấy đồ", "2026-10-01T09:00")]),
      proposes: ["event", "gọi Lan", vn("2026-12-24T09:00"), null],
    },
    ideas: {
      speaks: ctx([], [item("ý tưởng: app cho mèo", "2026-12-01T09:00", { ...open, kind: "note", createdAt: vn("2026-12-10T09:00") })]),
      silent: ctx([], [item("ý tưởng: app cho mèo", "2026-12-01T09:00", { ...open, kind: "note", createdAt: vn("2026-12-20T09:00") }), item("nghe nhạc", "2026-12-01T09:00", { ...open, kind: "note", createdAt: vn("2026-12-01T09:00") })]),
      proposes: ["event", "bắt đầu: app cho mèo", vn("2026-12-24T09:00"), null],
    },
  };
  await check("team: each specialist speaks for its own reason and stays silent otherwise", () => {
    for (const [id, { speaks, silent, proposes }] of Object.entries(scenes)) {
      const said = convene(speaks, []);
      assert.deepEqual(said.map((p) => [p.by, p.payload.kind, p.payload.title, p.payload.dueAt, p.payload.cron]), [[id, ...proposes]], id);
      assert.deepEqual(convene(silent, []), [], `${id} should stay silent`);
    }
  });

  await check("team: two a day, three waiting, never repeated, quiet after three refusals", () => {
    const all = Object.values(scenes).map((s) => s.speaks);
    const everything: Ctx = { ...ctx(all.flatMap((c) => [...c.items]), all.flatMap((c) => [...c.notes])) };
    const first = convene(everything, []);
    assert.deepEqual(first.map((p) => p.by), ["prep", "energy"]);
    type H = Parameters<typeof convene>[1][number];
    const h = (by: H["by"], key: string, over: Partial<H> = {}): H => ({ by, key, status: "pending", decidedBy: null, createdAt: vn("2026-12-22T09:00"), resolvedAt: null, ...over });
    const yesterday = first.map((p) => h(p.by, p.key));
    assert.deepEqual(convene(everything, yesterday).map((p) => p.by), ["money"], "two waiting leaves room for one");
    assert.deepEqual(convene(everything, yesterday.map((x) => ({ ...x, createdAt: NOW.toISOString() }))), []);
    const both = ctx([scenes.money, scenes.family].flatMap((s) => [...s.speaks.items]));
    assert.deepEqual(convene(both, []).map((p) => p.by), ["money", "family"]);
    const spoke = h("money", "other", { status: "executed", decidedBy: "human", resolvedAt: vn("2026-12-22T10:00") });
    assert.deepEqual(convene(both, [spoke]).map((p) => p.by), ["family", "money"], "whoever was silent longest goes first");
    const no = (n: number, over: Partial<H> = {}) => h("prep", `old${n}`, { status: "rejected", decidedBy: "human", resolvedAt: vn(`2026-12-1${n}T09:00`), ...over });
    assert.equal(isQuiet("prep", [no(1), no(2)], NOW), false);
    assert.equal(isQuiet("prep", [no(1), no(2), no(3)], NOW), true);
    assert.equal(isQuiet("prep", [no(1), no(2), no(3, { decidedBy: "auto" })], NOW), false, "expiry is not a refusal");
    assert.equal(isQuiet("prep", [no(1), no(2), no(3)], new Date(vn("2027-01-20T09:00"))), false);
    assert.equal(convene(everything, [no(1), no(2), no(3)])[0].by, "energy");
  });

  await check("team: proposals go through approval and chat, never touch autonomy, and expire", async () => {
    await seedItems("phỏng vấn ở FPT 9h 25/12");
    const c = await companion();
    const before = await service.loadSnapshot(NOW);
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 1);
    assert.deepEqual([before.pending[0].source, before.agenda.length], ["specialist", 1]);
    await c.bot.speakIfNeeded(NOW);
    await c.bot.speakIfNeeded(NOW);
    assert.equal(c.texts().filter((x) => x.startsWith("Người chuẩn bị:")).length, 1);
    await c.tap("chuẩn bị");
    const after = await service.loadSnapshot(NOW);
    assert.equal(after.agenda[0].title, "chuẩn bị: phỏng vấn ở FPT");
    assert.equal(after.trust.find((x) => x.kind === "event")!.streak, 1, "only the captured interview counts");
    await client.execute("INSERT INTO autopilot_grants VALUES ('event', 'x')");
    await service.undoAction(before.pending[0].id, NOW);
    assert.equal((await service.loadSnapshot(NOW)).trust.find((x) => x.kind === "event")!.level, "auto");

    await seedItems("sinh nhật mẹ 12/3");
    const [yearly] = (await service.loadSnapshot(NOW)).pending;
    await service.approveAction(yearly.id, noResearch, NOW);
    const [reminder] = (await service.loadSnapshot(NOW)).routines;
    assert.deepEqual([reminder.cronExpression, reminder.nextAt], ["0 8 5 3 *", vn("2027-03-05T08:00")]);
    assert.match((await service.captureText("sinh nhật mẹ khi nào?", noResearch, NOW)).answers[0], /12\/03/);

    await seedItems("phỏng vấn ở FPT 9h 25/12");
    await service.loadSnapshot(NOW);
    const expired = await service.loadSnapshot(later(4 * 86_400));
    assert.deepEqual([expired.pending.length, expired.team.find((m) => m.id === "prep")!.quiet, expired.team.find((m) => m.id === "prep")!.proposed], [0, false, 1]);
  });

  /** Plays a conversation; each line is [what is said, expected agenda or reply]. */
  async function talk(lines: Array<[say: string, expect: unknown[][] | RegExp]>, approve = true) {
    let t = 1;
    for (const [text, expected] of lines) {
      const r = await service.captureText(text, noResearch, later((t += 5)), null);
      if (expected instanceof RegExp) {
        assert.match(r.answers.join("\n"), expected, text);
        assert.equal(r.actions.length, 0, text);
        continue;
      }
      if (approve) for (const a of r.actions) await service.approveAction(a.id, noResearch, later((t += 1)));
      assert.deepEqual(await agenda(), expected, text);
    }
  }
  const at = (title: string, time: string) => [title, vn(time)];

  await check("context: short remarks lean on what was just said", async () => {
    await reset();
    await talk([
      ["mai 9h họp với Lan", [at("họp với Lan", "2026-12-24T09:00")]],
      ["dời nó sang 10h", [at("họp với Lan", "2026-12-24T10:00")]],
      ["à nhầm, 11h", [at("họp với Lan", "2026-12-24T11:00")]],
      ["chuyển sang thứ 6 nhé", [at("họp với Lan", "2026-12-25T11:00")]],
      ["huỷ cái đó đi", []],
    ]);
    await reset();
    await talk([
      ["gửi hợp đồng sáng mai", [at("gửi hợp đồng", "2026-12-24T08:00")]],
      ["xong rồi", []],
      ["huỷ cuộc họp đó", /việc nào/],
    ]);
  });

  await check("context: a correction replaces the waiting proposal instead of adding a second one", async () => {
    await reset();
    const waiting = async () => (await service.loadSnapshot(NOW)).pending.map((p) => [p.payload.title, p.payload.dueAt, p.payload.amountVnd]);
    const say = (text: string, s: number) => service.captureText(text, noResearch, later(s), null);
    await say("mai 9h họp với Lan", 1);
    await say("nhầm, 10h", 2);
    assert.deepEqual(await waiting(), [["họp với Lan", vn("2026-12-24T10:00"), null]]);
    await say("à không, họp với Nam", 3);
    assert.deepEqual(await waiting(), [["họp với Nam", vn("2026-12-24T10:00"), null]]);
    const yes = await say("ừ", 4);
    assert.deepEqual([yes.decided?.action, await waiting(), await agenda()], ["approve", [], [["họp với Nam", vn("2026-12-24T10:00")]]]);
    await say("mua sách 120k", 5);
    await say("nhầm 150k", 6);
    assert.equal((await waiting())[0][2], 150_000);
    assert.equal((await say("thôi", 7)).decided?.action, "reject");
    assert.equal((await service.loadSnapshot(NOW)).trust.find((x) => x.kind === "event")!.streak, 1, "a correction is not a refusal");
  });

  await check("context: never guesses between several things, or from something old or unsaid", async () => {
    await reset();
    const say = (text: string, now: Date) => service.captureText(text, noResearch, now, null);
    for (const text of ["ừ", "xong rồi", "dời nó sang 10h", "huỷ đi"]) assert.match((await say(text, NOW)).answers[0], /việc nào/, text);
    await say("mai 9h họp với Lan; mai 14h họp với Nam", NOW);
    assert.match((await say("ừ", later(5))).answers[0], /2 đề xuất/);
    assert.match((await say("dời nó sang 10h", later(6))).answers[0], /họp với Lan, họp với Nam/);
    await reset();
    await say("mai 9h họp với Lan", NOW);
    assert.match((await say("ừ", later(31 * 60))).answers[0], /Không có đề xuất/);
    assert.match((await say("huỷ đi", later(3 * 3600))).answers[0], /việc nào/);
    assert.equal((await service.loadSnapshot(NOW)).pending.length, 1);
    // Sentences of their own, though they start like a remark.
    for (const text of ["không ăn tối 8h", "được tặng sách", "xong việc nhà trước 20h"]) {
      assert.notEqual((await say(text, later(10))).actions.length, 0, text);
    }
  });

  await check("context: follow-up questions, reminders and related words", async () => {
    await seedItems("mua sách 120k; uống cà phê 45k; hôm qua uống cà phê 30k; mai 14h họp với Lan; thứ 6 9h khám răng");
    await talk([
      ["hôm nay tiêu bao nhiêu?", /165\.000đ/],
      ["còn hôm qua?", /30\.000đ/],
      ["thế còn cà phê thì sao?", /Hôm qua .*30\.000đ khớp với “cà phê”/],
      ["còn tháng này?", /75\.000đ khớp với “cà phê”/],
      ["mai có gì?", /họp với Lan/],
      ["còn thứ 6?", /khám răng/],
      ["gặp Lan khi nào?", /họp với Lan: 14:00 mai/],
    ]);
    const { actions } = await service.captureText("huỷ buổi gặp Lan", noResearch, later(90), null);
    assert.deepEqual(actions.map((x) => [x.payload.change?.op, x.payload.title]), [["cancel", "họp với Lan"]]);
    const c = await companion();
    const due = new Date(vn("2026-12-25T08:55"));
    await c.bot.speakIfNeeded(due);
    await c.say("xong rồi", due);
    const ids = (await service.loadSnapshot(due)).pending.filter((p) => p.payload.change?.op === "done");
    assert.deepEqual(ids.map((p) => p.payload.title), ["khám răng"], "the reminder is what 'xong rồi' answers");
  });

  await check("understanding: everyday ways to say it, and doubt when the user's own items are mentioned", async () => {
    await seedItems("mai 9h họp với Lan; mai 14h khám răng; mua sữa");
    const cases: Array<[string, string, string?]> = [
      ["lùi họp với Lan xuống 10h", "move"], ["khám răng chuyển qua chiều thứ 6", "move"], ["thôi không họp với Lan nữa", "cancel"],
      ["đã mua sữa", "done"], ["mua được sữa rồi nhé", "done"], ["mai bận gì không", "answer"], ["chừng nào họp với Lan?", "answer"],
      ["lịch hôm nay", "answer"], ["tổng chi tháng này", "answer"], ["trưa nay ăn bún hết 60k", "expense"],
      ["cứ 7h tối là học bài", "routine", "0 19 * * *"], ["mỗi sáng thứ 7 chạy bộ 6h", "routine", "0 6 * * 6"],
      ["mùng 1 hàng tháng cúng rằm", "routine", "0 8 1 * *"], ["8 rưỡi sáng mai đi siêu thị", "event"],
      ["đẩy họp với Lan sang thứ 6", "?"], ["bữa khám răng huỷ giùm mình", "?"], ["khám răng để tuần sau đi", "?"],
    ];
    for (const [text, expected, cron] of cases) {
      const { actions, answers } = await service.captureText(text, noResearch, later(5), null);
      const p = actions[0]?.payload;
      const got = answers.length > 0 ? "answer" : (p?.change?.op ?? (p!.reasons.includes("mentions_existing") ? "?" : p!.kind));
      assert.equal(got, expected, text);
      if (cron) assert.equal(p.cron, cron, text);
    }
    assert.equal(parseCapture("nhắc anh Minh gửi hợp đồng 4h chiều nay", NOW)[0].title, "nhắc anh Minh gửi hợp đồng");
  });

  await check("phrases: explained once, understood for every other item, and forgotten when wrong", async () => {
    await seedItems("mai 9h họp với Lan; mai 14h khám răng; mua sữa");
    let t = 10;
    const say = async (text: string) => (await service.captureText(text, noResearch, later((t += 5)), null)).actions;
    const change = (a: Awaited<ReturnType<typeof say>>) => a.map((x) => [x.kind, x.payload.change?.op, x.payload.title]);
    const phrases = async () => (await service.loadSnapshot(later(t))).phrases;

    await say("bữa khám răng huỷ giùm mình");
    const [explained] = await say("huỷ khám răng");
    assert.deepEqual((await service.loadSnapshot(later(t))).pending.map((p) => p.id), [explained.id], "the unclear attempt is replaced");
    assert.equal((await phrases()).length, 0, "nothing is learned before approval");
    await service.approveAction(explained.id, noResearch, later((t += 1)));
    assert.deepEqual((await phrases()).map((p) => [p.pattern, p.meaning]), [["bữa {x} huỷ giùm mình", "huỷ {x}"]]);

    const reused = await say("Bữa họp với Lan huỷ giùm mình nhé");
    assert.deepEqual(change(reused), [["change", "cancel", "họp với Lan"]]);
    assert.deepEqual([reused[0].status, reused[0].payload.reasons], ["pending", ["rephrased"]]);
    assert.equal((await say("bữa tiệc huỷ giùm mình"))[0].kind, "note", "an unknown item is never matched");
    await service.rejectAction(reused[0].id, later((t += 1)));
    assert.equal((await phrases()).length, 0, "a refusal forgets it");

    // A move learns the time as a blank, and never a fixed one.
    await say("đẩy họp với Lan sang thứ 6");
    const [moved] = await say("dời họp với Lan sang thứ 6");
    await service.approveAction(moved.id, noResearch, later((t += 1)));
    assert.deepEqual((await phrases()).map((p) => [p.pattern, p.meaning]), [["đẩy {x} sang {t}", "dời {x} sang {t}"]]);
    await service.undoAction(explained.id, later((t += 1)));
    const [other] = await say("đẩy khám răng sang 16h chủ nhật");
    assert.deepEqual([other.payload.title, other.payload.dueAt], ["khám răng", vn("2026-12-27T16:00")]);

    const { learnPhrase } = await import("./phrases");
    for (const [unclear, plain, isMove] of [
      ["đẩy khám răng đi chỗ khác", "dời khám răng sang 10h", true], ["khám răng", "huỷ khám răng", false],
      ["mua cho mẹ hộp thuốc", "huỷ khám răng", false], ["khám {x} răng", "huỷ khám răng", false],
    ] as const) assert.equal(learnPhrase(unclear, plain, "khám răng", isMove, NOW), null, unclear);
  });

  await check("plan: a goal becomes dated steps that fit the calendar, and one yes takes them all", async () => {
    await seedItems("phỏng vấn ở FPT 9h 28/12; mai 20h họp với Lan; uống thuốc mỗi ngày 21h");
    const say = (text: string, s: number, ask: null | (() => Promise<unknown>) = null) => service.captureText(text, noResearch, later(s), ask);
    // The deadline comes from the calendar: nobody said when the interview is.
    const r = await say("lên kế hoạch chuẩn bị phỏng vấn, 3 buổi", 5);
    assert.deepEqual(r.actions.map((x) => x.payload.title), [
      "phỏng vấn: tìm hiểu công ty và vị trí",
      "phỏng vấn: soạn ví dụ về việc mình từng làm; tập trả lời câu hỏi thường gặp",
      "phỏng vấn: phỏng vấn thử với một người; soạn giấy tờ, trang phục và đường đi",
    ]);
    assert.ok(r.actions.every((x) => x.status === "pending" && x.payload.dueAt! < vn("2026-12-28T00:00")));
    const [before] = [(await agenda()).length];
    assert.match((await say("ừ", 6)).answers[0], /Đã xếp 3 buổi/);
    assert.equal((await agenda()).length, before + 3);
    const snap = await service.loadSnapshot(later(7));
    assert.equal(snap.pending.filter((p) => p.payload.by?.id === "prep").length, 0, "already being prepared for");
    assert.equal(snap.trust.find((x) => x.kind === "event")!.streak, 2, "steps of a plan do not earn autonomy");

    assert.match((await say("lập kế hoạch dọn nhà", 10)).answers[0], /trước ngày nào/);
    const answered = await say("thứ 7", 11);
    assert.ok(answered.actions.length >= 2 && answered.actions.every((x) => x.payload.plan?.goal === "dọn nhà"));
    assert.match((await say("thôi", 12)).answers[0], /Đã bỏ kế hoạch/);
    assert.match((await say("lên kế hoạch ôn thi trước hôm nay", 13)).answers[0], /không còn thấy giờ trống/);
  });

  await check("plan: a missed step is moved to a time that still works, once, and never past the deadline", async () => {
    await seedItems("lên kế hoạch ôn thi trong 6 ngày, 3 buổi");
    const steps = (await service.loadSnapshot(NOW)).agenda;
    assert.equal(steps.length, 3);
    const missed = new Date(Date.parse(steps[0].dueAt!) + 3 * 3_600_000);
    const [fix] = (await service.loadSnapshot(missed)).pending;
    assert.deepEqual([fix.payload.by?.id, fix.payload.change?.op, fix.payload.title], ["replan", "move", steps[0].title]);
    assert.ok(fix.payload.dueAt! > missed.toISOString() && fix.payload.dueAt! < vn("2026-12-30T00:00"));
    assert.ok(steps.slice(1).every((s) => Math.abs(Date.parse(s.dueAt!) - Date.parse(fix.payload.dueAt!)) >= 3_600_000), "does not land on another step");
    assert.equal((await service.loadSnapshot(missed)).pending.length, 1);
    await service.approveAction(fix.id, noResearch, missed);
    assert.equal((await service.loadSnapshot(missed)).pending.length, 0);
    // Two missed steps are repaired one after the other: in order, apart, and never in the middle of the night.
    await seedItems("lên kế hoạch học vẽ trong 8 ngày, 4 buổi");
    const all = (await service.loadSnapshot(NOW)).agenda;
    await service.snoozeItem(all[0].id, 0, new Date(vn("2026-12-24T23:30")));
    let t = new Date(Date.parse(all[1].dueAt!) + 3 * 3_600_000);
    const offers: string[] = [];
    for (const title of [all[0].title, all[1].title]) {
      const pending = (await service.loadSnapshot(t)).pending;
      assert.deepEqual(pending.map((p) => p.payload.title), [title]);
      assert.equal((await service.loadSnapshot(t)).pending.length, 1, "the later step waits for the earlier one");
      offers.push(pending[0].payload.dueAt!);
      t = new Date(t.getTime() + 60_000);
      await service.approveAction(pending[0].id, noResearch, t);
    }
    assert.ok(Date.parse(offers[1]) - Date.parse(offers[0]) >= 3_600_000, offers.join());
    assert.ok(offers.every((at) => { const h = (new Date(at).getUTCHours() + 7) % 24; return h >= 7 && h <= 21; }), offers.join());
    await seedItems("lên kế hoạch ôn thi trong 6 ngày, 3 buổi");
    const tooLate = await service.loadSnapshot(new Date(vn("2026-12-30T12:00")));
    assert.equal(tooLate.pending.filter((p) => p.payload.by?.id === "replan").length, 0);
  });

  await check("plan: playbooks keep every step in order for any number of sessions", async () => {
    const { playbookSteps } = await import("./playbooks");
    for (const topic of ["chuẩn bị phỏng vấn", "ôn thi cuối kỳ", "đi du lịch Đà Lạt", "chuyển nhà", "tổ chức sinh nhật Hà", "viết báo cáo quý", "dọn nhà đón Tết", "làm bài thuyết trình"]) {
      const full = playbookSteps(topic, 5)!.map((s) => s.slice(s.indexOf(": ") + 2));
      for (let n = 1; n <= 8; n += 1) {
        const steps = playbookSteps(topic, n)!;
        assert.equal(steps.length, n);
        const text = steps.join(" ");
        assert.ok(full.every((s, i) => text.includes(s) && (i === 0 || text.indexOf(s) > text.indexOf(full[i - 1]))), `${topic} ${n}`);
        assert.ok(steps.every((s) => s.length <= 200));
      }
    }
    for (const topic of ["thi công nhà", "học lái xe", "tiết kiệm tiền"]) assert.equal(playbookSteps(topic, 3), null, topic);
  });

  await check("plan: the model may only choose from free times, and is corrected once by code", async () => {
    await seedItems("mai 20h họp với Lan");
    const drafts = async (...answers: unknown[]) => {
      const prompts: string[] = [];
      const r = await service.captureText("lên kế hoạch học lái xe trong 5 ngày, 2 buổi", noResearch, later(5), async (prompt) => {
        prompts.push(prompt);
        const next = answers[Math.min(prompts.length, answers.length) - 1];
        if (next instanceof Error) throw next;
        return next;
      });
      return { prompts, titles: r.actions.map((x) => x.payload.title), actions: r.actions };
    };
    const good = { steps: [{ slot: 3, title: "Tập lùi chuồng" }, { slot: 1, title: "Học luật cơ bản" }] };
    const first = await drafts(good);
    assert.deepEqual([first.prompts.length, first.titles], [1, ["Học luật cơ bản", "Tập lùi chuồng"]]);
    const fixed = await drafts({ steps: [{ slot: 99, title: "Bay lên trời" }, { slot: 1, title: "Học luật" }] }, good);
    assert.deepEqual([fixed.prompts.length, fixed.titles], [2, first.titles]);
    assert.match(fixed.prompts[1], /Bản trước bị trả lại: Chỉ được chọn slot/);
    for (const bad of [{ steps: [] }, "x", new Error("down"), { steps: [{ slot: 1, title: "Một" }, { slot: 1, title: "Hai" }] }, { steps: [{ slot: 1, title: "Một" }] }]) {
      assert.deepEqual((await drafts(bad)).titles, ["học lái xe (1/2)", "học lái xe (2/2)"], "falls back to a plain plan");
    }
  });

  await check("plan: 500 random calendars never clash, overfill a day or pass the deadline", async () => {
    const { freeSlots, spread } = await import("./planner");
    const { localDay } = await import("./time");
    let seed = 3;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 500; i += 1) {
      const busy = Array.from({ length: rand(40) }, () => new Date(NOW.getTime() + rand(20 * 48) * 1_800_000).toISOString());
      const end = localDay(NOW) + rand(25);
      const steps = spread({ topic: "x", sessions: rand(2) ? 1 + rand(8) : null, before: end }, freeSlots(end, busy, 7 + rand(15), NOW));
      const times = steps.map((s) => Date.parse(s.at));
      assert.ok(times.every((t) => t > NOW.getTime() && localDay(new Date(t)) < end));
      assert.ok(times.every((t) => busy.every((b) => Math.abs(Date.parse(b) - t) >= 3_600_000)));
      assert.ok(times.every((t, k) => k === 0 || t - times[k - 1] >= 3_600_000));
    }
  });

  await check("mission: one sentence tells what to look for, what to check and what is still missing", async () => {
    const { parseMission, missionLinks } = await import("./missions");
    const is = (text: string) => {
      const m = parseMission(text);
      return m && [m.id, m.missing, m.place, m.budget];
    };
    const expected: Array<[string, ReturnType<typeof is>]> = [
      ["tôi cần agent tìm thông tin voucher sale hoặc sản phẩm rẻ chất lượng", ["deal", true, null, null]],
      ["tim voucher shopee", ["deal", false, null, null]],
      ["tìm tai nghe bluetooth dưới 500k loại tốt", ["product", false, null, "dưới 500k"]],
      ["quán cà phê nào yên tĩnh đẹp ở Đà Lạt", ["food", false, "Đà Lạt", null]],
      ["tìm phòng trọ", ["housing", true, null, null]],
      ["tìm thợ sửa điều hoà gần Cầu Giấy", ["service", false, "Cầu Giấy", null]],
      ["vé máy bay từ Sài Gòn đi Huế ngày 20/1", ["travel", false, null, null]],
      ["làm hộ chiếu cần giấy tờ gì", ["paperwork", false, null, null]],
      ["giá vàng hôm nay", ["price", false, null, null]],
      ["tìm việc kế toán ở Hà Nội", ["job", false, "Hà Nội", null]],
      ["gợi ý quà sinh nhật cho mẹ", ["product", false, null, null]],
      ["tìm thông tin về luật đất đai mới", ["general", false, null, null]],
    ];
    for (const [text, want] of expected) assert.deepEqual(is(text), want, text);
    // Errands, plans, money already spent and changes stay what they were.
    for (const text of [
      "mua sữa", "mua tai nghe 500k", "tìm chìa khoá", "tìm lại ví", "mai tìm phòng trọ với Lan", "tìm quà cho mẹ 9h mai", "trả tiền điện 500k",
      "kiểm tra xe", "sẵn sàng họp", "canh chua cá lóc", "tìm phòng trọ xong rồi", "hỏi Lan quán nào ngon", "nhắc tôi tìm vé máy bay",
      "săn voucher Shopee mỗi sáng 9h", "đừng tìm vé máy bay nữa", "huỷ tìm phòng trọ", "chừng nào họp với Lan?", "mua voucher spa 300k",
    ]) assert.equal(is(text), null, text);
    for (const [text] of expected) {
      for (const link of missionLinks(parseMission(text)!, NOW)) {
        const url = new URL(link.url);
        assert.equal(url.protocol, "https:");
        assert.ok(!link.url.includes(" "));
      }
    }
  });

  await check("mission: asks once for what is missing, remembers the place, and searches only after approval", async () => {
    await reset();
    const started: Array<[string, number | undefined]> = [];
    const start = async (query: string, tracks?: number) => {
      started.push([query, tracks]);
      return `run-${started.length}`;
    };
    const say = (text: string, s: number) => service.captureText(text, start, later(s), null);
    const asked = await say("tôi cần tìm voucher sale hoặc sản phẩm rẻ chất lượng", 1);
    assert.deepEqual([asked.actions.length, asked.answers.length], [0, 1]);
    assert.match(asked.answers[0], /mua món gì/);
    const [deal] = (await say("tai nghe bluetooth dưới 500k", 2)).actions;
    assert.deepEqual([deal.kind, deal.status, deal.payload.mission?.id, deal.payload.mission?.budget], ["research", "pending", "deal", "dưới 500k"]);
    assert.match(deal.payload.mission!.brief, /tai nghe bluetooth[\s\S]*mã còn hạn[\s\S]*không đoán giá/);
    assert.equal(started.length, 0);
    await say("ừ", 3);
    assert.deepEqual(started, [[deal.payload.mission!.brief, 2]]);

    assert.match((await say("tìm quán phở ngon", 10)).answers[0], /khu vực nào/);
    const [pho] = (await say("quận 3", 11)).actions;
    assert.equal(pho.payload.mission?.place, "quận 3");
    await service.approveAction(pho.id, start, later(12));
    const [again] = (await say("tìm thợ sửa máy lạnh", 13)).actions;
    assert.equal(again.payload.mission?.place, "quận 3");
    assert.match(again.payload.mission!.plan, /như lần trước/);

    // Anything that is not the missing detail is read as usual, and the question is dropped.
    await reset();
    await say("tìm phòng trọ", 20);
    assert.equal((await say("mua sữa", 21)).actions[0].kind, "task");
    assert.equal((await say("quận 7", 22)).actions[0].kind, "note");
    await say("tìm phòng trọ", 23);
    assert.match((await say("thôi", 24)).answers[0], /không tìm nữa/);
    assert.equal((await say("giá vàng hôm nay", 25)).actions[0].payload.mission?.tracks, 1);
  });

  await check("mission: remembers what was paid before, tells only the user, and never mixes things up", async () => {
    const { parseMission, pastPurchase } = await import("./missions");
    await seedItems("mua tai nghe 450k hôm qua; mua tai nghe 380k 1/12/2026; ăn phở 60k; mua bàn 900k; mua máy giặt 7tr");
    const [card] = (await service.captureText("tìm voucher tai nghe bluetooth dưới 500k", noResearch, later(5), null)).actions;
    assert.match(card.payload.mission!.memory!, /450\.000đ.*22\/12\/2026.*Rẻ nhất trong 2 lần: 380\.000đ/);
    assert.ok(!/450\.000|380\.000|lần gần nhất/i.test(card.payload.mission!.brief), "stays on this machine");
    const spent = (title: string) => [{ title, amountVnd: 100_000, dueAt: NOW.toISOString() }];
    const recalls = (want: string, had: string) => pastPurchase(parseMission(want)!, spent(had)) !== null;
    for (const [want, had] of [["quán phở nào ngon ở quận 3", "phở"], ["tìm giày chạy bộ loại tốt", "giày"], ["tìm máy giặt loại tốt", "mua máy giặt LG"]]) {
      assert.ok(recalls(want, had), `${want} / ${had}`);
    }
    for (const [want, had] of [["tìm máy giặt loại tốt", "máy"], ["nên mua bàn nào", "bán"], ["tìm tai nghe rẻ", "tai heo"], ["làm hộ chiếu cần giấy tờ gì", "hộ chiếu"], ["tìm máy lọc nước loại tốt", "nước"]]) {
      assert.ok(!recalls(want, had), `${want} / ${had}`);
    }
  });

  await check("mission: a repeated hunt reminds with that day's links, an ordinary reminder with none", async () => {
    const { itemLinks } = await import("./missions");
    await reset();
    const c = await companion();
    await c.say("săn voucher tai nghe mỗi sáng 9h");
    await c.tap("săn voucher tai nghe");
    await c.bot.speakIfNeeded(new Date(vn("2027-01-02T08:52")));
    const told = c.texts().find((x) => x.startsWith("⏰"))!;
    assert.match(told, /săn voucher tai nghe[\s\S]*Shopee: https:\/\/shopee\.vn\/search\?keyword=tai%20nghe/);
    assert.match(decodeURIComponent(told), /tháng 1\/2027/);
    for (const title of ["họp với Lan", "mua sữa", "uống thuốc", "gọi thợ sửa điều hoà", "nộp hồ sơ"]) assert.deepEqual(itemLinks(title, NOW), [], title);
  });

  await check("memory: facts are kept after approval, used where they matter, and private ones stay here", async () => {
    await reset();
    const { parseFact } = await import("./memory");
    const topic = (text: string) => {
      const m = parseFact(text, NOW)?.memory;
      return m?.type === "fact" ? [m.topic, m.value] : null;
    };
    assert.deepEqual(topic("tôi ở quận 7"), ["home", "quận 7"]);
    assert.deepEqual(topic("nhà mình ở Cầu Giấy, Hà Nội"), ["home", "Cầu Giấy, Hà Nội"]);
    assert.deepEqual(topic("nhớ là tôi dị ứng với hải sản nhé"), ["diet", "dị ứng hải sản"]);
    assert.deepEqual(topic("mình đi giày size 42"), ["size:giày", "giày size 42"]);
    assert.deepEqual(topic("tôi thích cà phê ít đường"), ["other", "tôi thích cà phê ít đường"]);
    assert.equal(parseFact("nhớ là xe đậu ở tầng hầm B2", NOW)?.title, "xe đậu ở tầng hầm B2");
    assert.deepEqual(topic("nhớ là xe đậu ở tầng hầm B2"), ["other", "xe đậu ở tầng hầm B2"]);
    for (const text of ["nhớ mua sữa", "nhớ là mai họp 9h", "tối ở nhà Lan", "tôi ở nhà", "mình ở công ty", "tôi không ăn tối", "tôi ăn phở 60k", "tôi ở đâu?", "nhớ gọi mẹ", "tôi đi họp", "tôi ở lại công ty 20h"]) {
      assert.equal(topic(text), null, text);
    }

    const say = async (text: string, s: number) => service.captureText(text, noResearch, later(s), null);
    for (const [i, text] of ["tôi ở quận 7", "tôi dị ứng hải sản", "nhớ là mã cửa nhà là 2468", "tôi đi giày size 42"].entries()) {
      assert.equal((await say(text, i * 2)).actions[0].status, "pending", text);
      await say("ừ", i * 2 + 1);
    }
    const card = async (text: string, s: number) => (await say(text, s)).actions[0].payload.mission!;
    const food = await card("tìm quán ăn trưa ngon", 20);
    assert.equal(food.place, "quận 7");
    assert.match(food.plan, /nơi bạn ở.*dị ứng hải sản/);
    assert.match(food.brief, /Người hỏi: dị ứng hải sản/);
    assert.match((await card("tìm giày chạy bộ loại tốt", 21)).brief, /giày size 42/);
    // A door code never travels, even when the search mentions the same words.
    const door = await card("tìm khoá cửa nhà mã số loại tốt", 22);
    assert.ok(!/2468|hải sản|size 42/.test(JSON.stringify(door)));
    assert.match((await say("bạn nhớ gì về tôi?", 23)).answers[0], /quận 7[\s\S]*/);
    assert.match((await say("bạn nhớ gì về mã cửa?", 24)).answers[0], /^mã cửa nhà là 2468$/);

    // Moving house replaces the old address; undo brings it back, forgetting removes both.
    const moved = (await say("tôi ở Thủ Đức", 30)).actions[0];
    await service.approveAction(moved.id, noResearch, later(31));
    assert.equal((await card("tìm quán phở", 32)).place, "Thủ Đức");
    await service.undoAction(moved.id, later(33));
    assert.equal((await card("tìm quán phở", 34)).place, "quận 7");
    const again = (await say("tôi ở Thủ Đức", 35)).actions[0];
    await service.approveAction(again.id, noResearch, later(36));
    await service.forgetMemory(again.id);
    assert.match((await say("tìm quán phở", 37)).answers[0], /khu vực nào/);
  });

  await check("memory: one sentence teaches a new kind of search, better than the built-in guess", async () => {
    await reset();
    const say = async (text: string, s: number) => service.captureText(text, noResearch, later(s), null);
    const before = (await say("tìm sân bóng", 0)).actions[0].payload.mission!;
    assert.equal(before.name, undefined);
    const [lesson] = (await say("dạy: tìm sân bóng thì kiểm tra giá giờ tối, đèn, chỗ gửi xe; loại sân xuống cấp, hỏi khu vực", 1)).actions;
    assert.deepEqual(lesson.payload.memory, { type: "skill", name: "sân bóng", check: "giá giờ tối, đèn, chỗ gửi xe", avoid: "sân xuống cấp", place: true });
    assert.equal((await say("tìm sân bóng", 2)).actions[0].payload.mission!.name, undefined, "not before approval");
    await service.approveAction(lesson.id, noResearch, later(3));
    assert.match((await say("tìm sân bóng", 4)).answers[0], /khu vực nào/);
    const learned = (await say("Gò Vấp", 5)).actions[0].payload.mission!;
    assert.deepEqual([learned.name, learned.place], ["Tìm sân bóng", "Gò Vấp"]);
    assert.match(learned.brief, /giá giờ tối, đèn, chỗ gửi xe[\s\S]*sân xuống cấp/);
    assert.equal((await say("sân bóng nào còn trống ở quận 7", 6)).actions[0].payload.mission!.name, "Tìm sân bóng");
    assert.equal((await say("tìm quán phở ở quận 7", 7)).actions[0].payload.mission!.id, "food");
    await service.forgetMemory(lesson.id);
    assert.equal((await say("tìm sân bóng", 8)).actions[0].payload.mission!.name, undefined);
  });

  await check("foundation: a daily backup opens on its own with the same data, and only seven are kept", async () => {
    const { createClient } = await import("@libsql/client");
    const { backupDatabase, backupDir, listBackups } = await import("@/db/backup");
    await seedItems("mai 9h họp với Lan");
    const dir = backupDir()!;
    // Earlier tests played with later dates; the copy made now must survive them.
    assert.equal(listBackups().length, 7);
    await service.backUpNow(NOW);
    assert.ok(dir.startsWith(tempDir));
    const file = path.join(dir, "nura-2026-12-23.db");
    // Attached so DETACH releases the file: Windows cannot delete it below while it is open.
    const copy = createClient({ url: ":memory:" });
    await copy.execute({ sql: "ATTACH DATABASE ? AS saved", args: [file] });
    assert.ok(listBackups().includes("nura-2026-12-23.db") && listBackups().length === 7);
    assert.equal((await copy.execute("SELECT title FROM saved.life_items")).rows[0].title, "họp với Lan");
    await copy.execute("DETACH DATABASE saved");
    copy.close();
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0, "personal data is readable by its owner only");
    // The same day is not copied twice unless asked, and the user's other files are left alone.
    assert.equal(await backupDatabase("2026-12-23"), false);
    for (const f of listBackups()) fs.rmSync(path.join(dir, f));
    fs.writeFileSync(path.join(dir, "ghi-chu.db"), "x");
    await Promise.all([backupDatabase("2026-12-24"), backupDatabase("2026-12-24")]);
    for (let d = 1; d <= 9; d += 1) await backupDatabase(`2027-01-0${d}`);
    assert.deepEqual(listBackups(), [9, 8, 7, 6, 5, 4, 3].map((d) => `nura-2027-01-0${d}.db`));
    assert.ok(fs.existsSync(path.join(dir, "ghi-chu.db")));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith(".")), [], "no half-written files");
    assert.equal(await backupDatabase("../../etc"), false);
    const { foundation } = await service.loadSnapshot(new Date("2027-01-20T03:00:00Z"));
    assert.deepEqual(foundation, { backup: "2027-01-20", ai: false, search: false, telegram: false });
  });

  await check("mission: every brief fits its limits and passes the research gates", async () => {
    const { isPromptExtractionAttempt } = await import("@/mastra/security/prompt-guard");
    const { detectRecencyHours } = await import("@/mastra/workflows/source-reconcile");
    const { parseMission, toPayload } = await import("./missions");
    const { MISSION_IDS, actionPayloadSchema } = await import("./types");
    const base = parseMission(`tìm ${"đồ chơi gỗ ".repeat(25)}`)!;
    for (const id of MISSION_IDS) {
      const payload = actionPayloadSchema.parse(toPayload({ ...base, id, place: "x".repeat(60), budget: "9".repeat(40) }, NOW));
      assert.ok(payload.mission!.brief.length <= 1600, `${id} ${payload.mission!.brief.length}`);
      assert.equal(isPromptExtractionAttempt(payload.mission!.brief), false, id);
      assert.equal(detectRecencyHours(payload.mission!.brief), undefined, id);
    }
  });

  await check("model help: off by default, only when rules are unsure, and never trusted blindly", async () => {
    const { aiEnabled, rewrite, buildPrompt, MAX_REWRITES_PER_DAY } = await import("./understand");
    assert.deepEqual([aiEnabled({}), aiEnabled({ NURA_AUTOPILOT_AI: "" }), aiEnabled({ NURA_AUTOPILOT_AI: "on" })], [false, false, true]);
    await seedItems("mai 9h họp với Lan; mai 14h khám răng");
    let calls = 0;
    const model = (...sentences: string[]) => async () => ((calls += 1), { sentences });
    const say = (text: string, ask: () => Promise<unknown>) => service.captureText(text, noResearch, later(5), ask);

    await say("mai 10h gọi khách", model("huỷ họp với Lan"));
    assert.equal(calls, 0, "a clear sentence costs nothing");
    const [helped] = (await say("chắc bữa mai khỏi qua chỗ nha sĩ quá", model("huỷ khám răng"))).actions;
    assert.deepEqual([helped.status, helped.payload.change?.op, helped.payload.title, helped.payload.reasons], ["pending", "cancel", "khám răng", ["rephrased"]]);
    await say("chắc bữa mai khỏi qua chỗ nha sĩ quá", model("huỷ khám răng"));
    assert.equal(calls, 1, "the same sentence is not paid for twice");
    assert.match((await say("dạo này ví mình mỏng đi cỡ nào", model("tháng này tiêu bao nhiêu?"))).answers[0], /Tôi hiểu là/);

    const kept = "trời hôm nay đẹp quá nhỉ";
    let variant = 0;
    for (const bad of [model(), model("nghiên cứu giá vàng"), model("abc xyz"), async () => ({ sentences: "x" }), async () => { throw new Error("down"); }]) {
      const [a] = (await say(`${kept} ${(variant += 1)}`, bad)).actions;
      assert.ok(a.payload.title.startsWith(kept.slice(0, 5)) && !a.payload.reasons.includes("rephrased"), "falls back to the user's own words");
    }
    const prompt = buildPrompt("x".repeat(2000), Array.from({ length: 50 }, (_, i) => `việc ${i} ${"y".repeat(100)}`), NOW);
    assert.ok(prompt.length < 1500, `prompt is bounded: ${prompt.length}`);
    const day = new Date(vn("2027-02-01T09:00"));
    let paid = 0;
    for (let i = 0; i < MAX_REWRITES_PER_DAY + 10; i += 1) await rewrite(`câu ${i}`, [], day, async () => ((paid += 1), { sentences: [] }));
    assert.equal(paid, MAX_REWRITES_PER_DAY);
  });

  await check("passing time: missed routines and expired proposals do not pile up", async () => {
    await seedItems("uống thuốc mỗi ngày 21h");
    for (let d = 0; d < 10; d += 1) await service.loadSnapshot(later(d * 86_400));
    assert.equal((await service.loadSnapshot(later(9 * 86_400))).agenda.length, 1);
    await reset();
    await service.captureText("mai 9h họp với Lan; mua sách 120k", noResearch, NOW);
    assert.deepEqual((await service.loadSnapshot(later(5 * 86_400))).pending.map((p) => p.kind), ["expense"], "a past expense can still be agreed to");
    assert.deepEqual(parseCapture("gọi mẹ 20h tối nay", NOW).map((p) => [p.title, p.dueAt]), [["gọi mẹ", vn("2026-12-23T20:00")]]);
  });

  client.close();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain SQLite handles after close().
  }
  process.stdout.write(`\nSummary: ${passed}/${passed + failed} autopilot contract tests passed.\n\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
