/**
 * Telegram companion: brings Autopilot to one person's private chat, both ways.
 *
 * - Listens to exactly one owner. Everyone else is ignored without a reply.
 * - Speaks first only for a reason: a reminder, the morning and evening notes,
 *   a new habit, or a finished research run. Each is sent once.
 * - Uses the same service as the web page, so every trust rule applies here too.
 */
import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { db, ensureDbInitialized } from "@/db";
import { appendAuditLog } from "@/db/governance-repository";
import { getResearchRunById } from "@/db/repository";
import { autopilotActions, autopilotDeliveries, lifeItems, type LifeItemRow } from "@/db/schema";
import type { AgentRole } from "@/mastra/auth/scopes";
import { sanitizeUserFacingOutput } from "@/mastra/security/prompt-guard";
import { WEEKDAYS, money, pad, when } from "./format";
import { foldVietnamese } from "./parser";
import { parseQuestion } from "./questions";
import {
  AutopilotError,
  approveAction,
  captureText,
  decidePlan,
  dropItem,
  loadSnapshot,
  postponeOpenItems,
  rejectAction,
  rememberQuestion,
  scheduleItem,
  setAutonomy,
  setFocus,
  setItemDone,
  snoozeItem,
  undoAction,
  type ActionView,
  type AutopilotSnapshot,
  type StartResearch,
} from "./service";
import { describeMemory } from "./memory";
import { itemLinks, missionLinks, missionName, type MissionLink } from "./missions";
import { ResearchRefusedError, startAutopilotResearch } from "./start-research";
import { DAY_MS, localDay, localParts } from "./time";
import { ACTION_KINDS, type ActionKind, type ActionPayload, type SpecialistId, type UncertaintyReason } from "./types";

/** Chat apps never act as admin, matching EXTERNAL_CHANNEL_ROLES. */
const COMPANION_ROLE: AgentRole = "infra";
const REMIND_AHEAD_MS = 10 * 60_000;
const REMIND_LATE_MS = 60 * 60_000;
const SNOOZE_MS = 30 * 60_000;
const POLL_SECONDS = 20;
const MAX_LINES = 15;

const KIND: Record<ActionKind, string> = {
  event: "lịch hẹn", task: "việc cần làm", expense: "chi tiêu", note: "ghi chú", research: "nghiên cứu", routine: "việc định kỳ", change: "thay đổi", memory: "ghi nhớ",
};
const DOUBT: Record<UncertaintyReason, string> = {
  ambiguous_hour: "sáng hay chiều?",
  time_passed: "giờ này hôm nay đã qua nên tôi chuyển sang mai",
  in_past: "thời điểm này đã qua",
  amount_only: "có phải khoản chi không?",
  missing_day: "chưa rõ thứ mấy",
  mentions_existing: "⚠ câu này nhắc tới việc bạn đang có; duyệt sẽ tạo thêm việc mới",
  rephrased: "tôi suy ra từ câu của bạn, kiểm tra giúp tôi",
  not_new: "⚠ câu này có vẻ là huỷ, đổi, hỏi hoặc kể lại, nhưng tôi không thấy việc nào khớp; duyệt sẽ tạo việc mới",
};
const HELP = [
  "Nhắn cho tôi như nhắn cho một người bạn:",
  "• mai 9h họp với Lan",
  "• mua sách 120k",
  "• uống thuốc mỗi ngày 21h",
  "• tìm voucher Shopee cho tai nghe dưới 500k",
  "• quán phở nào ngon ở quận 3, làm hộ chiếu cần giấy tờ gì",
  "• nghiên cứu xu hướng xe điện 2027",
  "• nhớ là tôi dị ứng hải sản; hoặc hỏi: bạn nhớ gì về tôi?",
  "• dạy: tìm sân bóng thì kiểm tra giá giờ, đèn, loại sân xuống cấp, hỏi khu vực",
  "• lên kế hoạch ôn thi trước thứ 6, 3 buổi",
  "• dời họp với Lan sang 10h",
  "Nói tiếp cũng được: “à nhầm, 10h”, “dời nó sang mai”, “xong rồi”, “ừ”.",
  "• huỷ họp với Lan, hoặc: mua sách xong rồi",
  "",
  "Hỏi “tháng này tiêu bao nhiêu”, “chiều mai rảnh không”, “họp với Lan khi nào”, hoặc gõ /homnay để xem lịch.",
].join("\n");

interface Button {
  text: string;
  callback_data: string;
}
type Keyboard = Button[][];

interface IncomingMessage {
  message_id: number;
  text?: string;
  chat: { id: number; type: string };
  from?: { id: number; is_bot?: boolean };
  reply_markup?: { inline_keyboard?: Keyboard };
}
export interface CompanionUpdate {
  update_id: number;
  message?: IncomingMessage;
  callback_query?: { id: string; from: { id: number }; data?: string; message?: IncomingMessage };
}

const short = (text: string, max = 28) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function cadence(cron: string): string {
  const [minute, hour, date, month, weekdays] = cron.split(" ");
  const time = `${pad(+hour)}:${pad(+minute)}`;
  if (month !== "*") return `${time} ngày ${date}/${month} hằng năm`;
  if (date !== "*") return `${time} ngày ${date} hằng tháng`;
  if (weekdays === "*") return `${time} mỗi ngày`;
  return `${time} ${weekdays.split(",").map((d) => WEEKDAYS[+d]).join(", ")} hằng tuần`;
}

const SPECIALIST: Record<SpecialistId, string> = {
  replan: "Người bám kế hoạch", prep: "Người chuẩn bị", energy: "Người giữ sức", money: "Thủ quỹ", people: "Người kết nối", ideas: "Người nhặt ý tưởng",
  family: "Người giữ ngày", health: "Người gác đêm", learning: "Gia sư",
};
const OP = { cancel: "Huỷ", move: "Dời", done: "Xong" } as const;

function describe({ payload: p }: ActionView, now: Date): string {
  if (p.memory) return `Nhớ: ${describeMemory(p.memory)}`;
  if (p.change) {
    const { op, before, target } = p.change;
    const from = before.dueAt ? when(before.dueAt, before.allDay, now) : null;
    const facts =
      target === "routine"
        ? `cả chuỗi ${cadence(p.cron!)}`
        : op === "move" ? `${from ?? "không hạn"} → ${when(p.dueAt!, p.allDay, now)}` : from;
    return `${OP[op]}: ${p.title}${[facts, ...p.reasons.map((r) => DOUBT[r])].filter(Boolean).map((x) => ` · ${x}`).join("")}`;
  }
  const facts = [
    p.mission ? (p.mission.name ?? missionName(p.mission.id)).toLowerCase() : KIND[p.kind],
    p.amountVnd && money(p.amountVnd),
    p.dueAt && p.kind !== "expense" && when(p.dueAt, p.allDay, now),
    p.cron && cadence(p.cron),
    ...p.reasons.map((r) => DOUBT[r]),
  ];
  return `${p.title} (${facts.filter(Boolean).join(" · ")})`;
}

const linkLines = (links: readonly MissionLink[]) =>
  links.length > 0 ? `\nXem ngay:\n${links.map((l) => `${l.name}: ${l.url}`).join("\n")}` : "";

/** What will be checked, and where to look without waiting for it. */
function lookup({ mission }: ActionPayload, now: Date): string {
  if (!mission) return "";
  return `${mission.memory ? `\n${mission.memory}` : ""}\n${mission.plan}${linkLines(missionLinks(mission, now))}`;
}

function describeShort(p: ActionPayload): string {
  if (!p.change) return p.title;
  if (p.change.target === "routine") return `Huỷ cả chuỗi: ${p.title}`;
  // Alternatives often share a title, so the time comes first.
  const at = p.change.before.dueAt && localParts(p.change.before.dueAt);
  return `${OP[p.change.op]}${at ? ` (${pad(at.hour)}:${pad(at.minute)} ${pad(at.date)}/${pad(at.month)})` : ""}: ${p.title}`;
}

const decide = (action: ActionView): Button[] => [
  { text: `✓ ${short(describeShort(action.payload), 48)}`, callback_data: `a:${action.id}` },
  { text: "✕ Bỏ", callback_data: `r:${action.id}` },
];

export interface CompanionOptions {
  token: string;
  /** Null = setup mode: the bot only tells people their own chat ID. */
  ownerId: number | null;
  fetchImpl?: typeof fetch;
  startResearch?: StartResearch;
}

export class TelegramCompanion {
  private offset = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly startResearch: StartResearch;

  constructor(private readonly options: CompanionOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.startResearch = options.startResearch ?? ((query, tracks) =>
      startAutopilotResearch(query, { role: COMPANION_ROLE, userId: String(options.ownerId), source: "telegram" }, tracks));
  }

  private async call<T>(method: string, body: Record<string, unknown>): Promise<T> {
    let failure: string;
    try {
      const res = await this.fetchImpl(`https://api.telegram.org/bot${this.options.token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout((POLL_SECONDS + 15) * 1000),
      });
      const data = (await res.json()) as { ok: boolean; result: T; description?: string };
      if (data.ok) return data.result;
      failure = data.description ?? `HTTP ${res.status}`;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    // The token is part of the URL, so no error may leave here unscrubbed.
    throw new Error(`Telegram ${method}: ${failure.replaceAll(this.options.token, "[REDACTED]")}`);
  }

  private send(text: string, keyboard: Keyboard = [], chatId = this.options.ownerId) {
    return this.call("sendMessage", {
      chat_id: chatId,
      text: text.slice(0, 4000),
      ...(keyboard.length > 0 ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    });
  }

  /** Returns false when this key was already handled, by this process or another. */
  private async claim(key: string, now: Date): Promise<boolean> {
    const rows = await db
      .insert(autopilotDeliveries)
      .values({ key, createdAt: now.toISOString() })
      .onConflictDoNothing()
      .returning();
    return rows.length > 0;
  }

  /** Returns whether this call was the one that sent it. */
  private async sendOnce(key: string, now: Date, text: string, keyboard: Keyboard = []): Promise<boolean> {
    if (!(await this.claim(key, now))) return false;
    try {
      await this.send(text, keyboard);
      return true;
    } catch (err) {
      await db.delete(autopilotDeliveries).where(eq(autopilotDeliveries.key, key));
      throw err;
    }
  }

  // --- Listening ----------------------------------------------------------

  async pollOnce(waitSeconds = POLL_SECONDS): Promise<void> {
    const updates = await this.call<CompanionUpdate[]>("getUpdates", {
      offset: this.offset,
      timeout: waitSeconds,
      allowed_updates: ["message", "callback_query"],
    });
    for (const update of updates) {
      // Advance first: the owner is told about failures, so nothing is replayed.
      this.offset = Math.max(this.offset, update.update_id + 1);
      await this.handle(update);
    }
  }

  async handle(update: CompanionUpdate, now = new Date()): Promise<void> {
    await ensureDbInitialized();
    const { message, callback_query: tap } = update;
    const { ownerId } = this.options;

    if (ownerId === null) {
      if (message?.chat.type === "private" && message.text?.startsWith("/start")) {
        await this.send(
          `Chat ID của bạn là ${message.chat.id}.\nĐặt NURA_AUTOPILOT_TELEGRAM_CHAT_ID=${message.chat.id} trong .env.local rồi khởi động lại Nura.`,
          [],
          message.chat.id,
        );
      }
      return;
    }

    const fromOwner = tap
      ? tap.from.id === ownerId
      : message?.chat.type === "private" && message.chat.id === ownerId && message.from?.id === ownerId;
    if (!fromOwner || !(await this.claim(`update:${update.update_id}`, now))) return;

    if (tap) return this.onTap(tap, now);
    const text = message?.text?.trim();
    if (!text) return void (await this.send("Hiện tôi chỉ đọc được tin nhắn chữ."));
    try {
      await this.onText(text, now);
    } catch (err) {
      await this.send(this.explain(err));
    }
  }

  private explain(err: unknown): string {
    if (err instanceof AutopilotError) {
      const texts: Record<AutopilotError["code"], string> = {
        TOO_MANY_ITEMS: "Nhiều quá, mỗi lần tối đa 20 việc thôi nhé.",
        NOTHING_TO_CAPTURE: "Tôi chưa thấy việc nào trong tin nhắn này.",
        NOT_ACTIONABLE: "Mục này đã được xử lý rồi.",
        SUPERSEDED: "Việc này đã đổi tiếp sau đó. Bạn hoàn tác thay đổi mới hơn trước nhé.",
        NOT_EARNED: "Loại việc này chưa đủ 5 lần duyệt liên tiếp.",
      };
      return texts[err.code];
    }
    if (err instanceof ResearchRefusedError) {
      return err.code === "LIVE_KEYS_MISSING"
        ? "Chưa chạy được nghiên cứu vì Nura thiếu API key. Tôi vẫn giữ đề xuất này."
        : err.message;
    }
    console.error("[autopilot-companion]", err instanceof Error ? err.message : String(err));
    return "Có lỗi nên tôi chưa làm được. Bạn thử lại giúp tôi.";
  }

  private async onText(text: string, now: Date) {
    const folded = foldVietnamese(text).replace(/[?!.\s]+$/, "");
    if (/^\/(start|help)\b/.test(folded)) return this.send(HELP);
    if (/^\/homnay\b/.test(folded) || /^(hom nay|mai|ngay mai|sap toi)( toi)? (co|lam|phai lam)( viec)? (gi|nhung gi)( khong)?$/.test(folded)) {
      const question = parseQuestion(text, now);
      if (question) rememberQuestion(question, now);
      return this.send(this.agenda(await loadSnapshot(now), now));
    }
    if (folded.startsWith("/")) return this.send(HELP);

    const result = await captureText(text, this.startResearch, now);
    await this.audit("capture", "inbox", { executed: result.executed, pending: result.pending });
    if (result.decided) await this.audit(result.decided.action, result.decided.id, { said: true });
    const done = result.actions.filter((a) => a.status === "executed");
    const waiting = result.actions.filter((a) => a.status === "pending");
    for (const reply of result.answers) await this.send(reply);
    if (result.actions.length === 0) return;
    await this.send(
      [
        ...(done.length > 0 ? ["Đã làm:", ...done.map((a) => `✓ ${describe(a, now)}`)] : []),
        ...(waiting.length > 0 ? ["Bạn duyệt giúp tôi:", ...waiting.map((a) => `• ${describe(a, now)}${lookup(a.payload, now)}`)] : []),
      ].join("\n"),
      [
        ...(waiting[0]?.payload.plan
          ? [[
              { text: "✓ Nhận cả kế hoạch", callback_data: `P:${waiting[0].payload.plan.id}` },
              { text: "✕ Bỏ", callback_data: `R:${waiting[0].payload.plan.id}` },
            ]]
          : []),
        ...waiting.map(decide),
        ...done.map((a) => [{ text: `↩ Hoàn tác: ${short(a.payload.title)}`, callback_data: `u:${a.id}` }]),
      ],
    );
  }

  private async onTap(tap: NonNullable<CompanionUpdate["callback_query"]>, now: Date) {
    const data = tap.data ?? "";
    const verb = data.slice(0, 1);
    const id = data.slice(2);
    let line = "";
    let next: Button[] = [];
    let earned: ActionKind | null = null;
    try {
      switch (verb) {
        case "a": {
          const kind = await approveAction(id, this.startResearch, now);
          await this.audit("approve", id, { kind });
          line = kind === "research" ? "✓ Đang nghiên cứu, xong tôi sẽ nhắn" : "✓ Đã làm";
          if (kind !== "research") next = [{ text: "↩ Hoàn tác", callback_data: `u:${id}` }];
          if ((await loadSnapshot(now)).trust.find((t) => t.kind === kind)?.canGrant) earned = kind;
          break;
        }
        case "P":
        case "R": {
          const steps = await decidePlan(id, verb === "P", this.startResearch, now);
          await this.audit(verb === "P" ? "approve_plan" : "reject_plan", id, { steps });
          line = verb === "P" ? `✓ Đã xếp ${steps} buổi` : "✕ Đã bỏ kế hoạch";
          break;
        }
        case "r":
          await this.audit("reject", id, { kind: await rejectAction(id, now) });
          line = "✕ Đã bỏ";
          break;
        case "u": {
          const earlier = (await loadSnapshot(now)).activity.find((x) => x.id === id);
          const kind = await undoAction(id, now);
          await this.audit("undo", id, { kind });
          line = kind === "change" ? "↩ Đã trả lại như cũ" : earlier?.payload.by ? "↩ Đã hoàn tác" : `↩ Đã hoàn tác. Từ giờ tôi sẽ hỏi trước với ${KIND[kind]}`;
          break;
        }
        case "d":
          await setItemDone(id, true, now);
          await this.audit("set_done", id, { done: true });
          line = "✓ Xong";
          break;
        case "s":
          line = `⏰ Đã hoãn tới ${when(await snoozeItem(id, SNOOZE_MS, now), false, now)}`;
          await this.audit("snooze", id, {});
          break;
        case "l":
          line = `📌 Đã xếp vào ${when(await scheduleItem(id, now), false, now)}, tôi sẽ nhắc`;
          await this.audit("schedule", id, {});
          break;
        case "x":
          await dropItem(id);
          await this.audit("drop", id, {});
          line = "Đã bỏ. Nhẹ đầu hơn rồi";
          next = [{ text: "↩ Lấy lại", callback_data: `o:${id}` }];
          break;
        case "o":
          await setItemDone(id, false, now);
          await this.audit("set_done", id, { done: false });
          line = "↩ Đã lấy lại";
          break;
        case "p": {
          const moved = await postponeOpenItems(Number(id), now);
          await this.audit("postpone", "inbox", { moved });
          line = moved > 0 ? `→ Đã dời ${moved} việc` : "Không còn việc nào cần dời";
          break;
        }
        case "g": {
          const kind = ACTION_KINDS.find((k) => k === id);
          if (!kind) return;
          await setAutonomy(kind, true, now);
          await this.audit("set_autonomy", kind, { auto: true });
          line = `✓ Từ giờ tôi tự làm ${KIND[kind]}. Bạn hoàn tác một lần là tôi quay lại hỏi trước`;
          break;
        }
        default:
          return;
      }
    } catch (err) {
      await this.call("answerCallbackQuery", { callback_query_id: tap.id, text: this.explain(err).slice(0, 190), show_alert: true });
      return;
    }

    await this.call("answerCallbackQuery", { callback_query_id: tap.id, text: line.slice(0, 190) });
    if (tap.message?.text) {
      // Replace only the tapped row; the other proposals in the message stay usable.
      // Choosing one alternative closes the others, so their buttons go too.
      const pending = new Set((await loadSnapshot(now)).pending.map((p) => `a:${p.id}`));
      const rows = (tap.message.reply_markup?.inline_keyboard ?? []).filter(
        (r) => !r[0].callback_data.startsWith("a:") || r.some((b) => b.callback_data === data) || pending.has(r[0].callback_data),
      );
      const row = rows.findIndex((r) => r.some((b) => b.callback_data === data));
      const label = rows[row]?.[0].text.replace(/^(✓|↩ Hoàn tác:?|↩)\s*/, "") ?? "";
      const named = verb === "a" || verb === "r" || verb === "u";
      if (verb === "a" && next.length > 0 && label) next[0].text = `↩ Hoàn tác: ${label}`;
      await this.call("editMessageText", {
        chat_id: this.options.ownerId,
        message_id: tap.message.message_id,
        text: `${tap.message.text}\n${line}${named && label ? `: ${label}` : ""}`.slice(0, 4000),
        reply_markup: { inline_keyboard: rows.flatMap((r, i) => (i !== row ? [r] : next.length > 0 ? [next] : [])) },
      });
    }
    if (earned) {
      // Declining by silence is an answer too, so this is offered once a month at most.
      await this.sendOnce(
        `earned:${earned}:${Math.floor(localDay(now) / 30)}`,
        now,
        `Bạn vừa duyệt ${KIND[earned]} ít nhất 5 lần liên tiếp. Lần sau tôi tự làm rồi báo lại nhé? Chỗ nào không chắc tôi vẫn hỏi.`,
        [[{ text: "Cho phép tự làm", callback_data: `g:${earned}` }]],
      );
    }
  }

  private audit(action: string, targetId: string, detail: Record<string, unknown>) {
    return appendAuditLog({
      actorRole: COMPANION_ROLE,
      action: `autopilot.${action}`,
      targetType: "autopilot",
      targetId,
      detail: { ...detail, via: "telegram" },
    });
  }

  // --- Speaking first -----------------------------------------------------

  private agenda(snapshot: AutopilotSnapshot, now: Date): string {
    const horizon = localDay(now) + 1;
    const items = snapshot.agenda.filter((i) => i.dueAt === null || localDay(i.dueAt) <= horizon);
    const lines = items.slice(0, MAX_LINES).map((i) => {
      if (!i.dueAt) return `• ${i.title}`;
      return `• ${when(i.dueAt, i.allDay, now)}: ${i.title}${i.dueAt <= now.toISOString() ? " (quá hạn)" : ""}`;
    });
    if (items.length > MAX_LINES) lines.push(`… và ${items.length - MAX_LINES} việc nữa`);
    const { focus } = snapshot.briefing;
    return [
      ...(lines.length > 0 ? lines : ["Lịch đang trống."]),
      ...(focus.type === "conflict" ? ["", `⚠ Sát giờ nhau: ${focus.titles.join(" và ")}`] : []),
      ...(snapshot.pending.length > 0 ? ["", `${snapshot.pending.length} đề xuất đang chờ bạn duyệt.`] : []),
    ].join("\n");
  }

  /** Sends whatever is due now. Safe to call as often as you like. */
  async speakIfNeeded(now = new Date()): Promise<void> {
    if (this.options.ownerId === null) return;
    const snapshot = await loadSnapshot(now);
    const { hour } = localParts(now);
    const today = localDay(now);

    for (const item of snapshot.agenda) {
      if (!item.dueAt || item.allDay) continue;
      const left = Date.parse(item.dueAt) - now.getTime();
      if (left > REMIND_AHEAD_MS || left < -REMIND_LATE_MS) continue;
      const reminded = await this.sendOnce(`remind:${item.id}:${item.dueAt}`, now, `⏰ ${item.title}\n${when(item.dueAt, false, now)}${linkLines(itemLinks(item.title, now))}`, [
        [{ text: "✓ Xong", callback_data: `d:${item.id}` }],
        [{ text: "Hoãn 30 phút", callback_data: `s:${item.id}` }],
      ]);
      // So that a plain "xong rồi" is understood.
      if (reminded) setFocus([item.id], now);
    }

    for (const idea of snapshot.pending.filter((a) => a.payload.by)) {
      const { id, why } = idea.payload.by!;
      const asked = await this.sendOnce(`team:${idea.id}`, now, `${SPECIALIST[id]}:\n${why}\n\n• ${describe(idea, now)}`, [decide(idea)]);
      if (asked) setFocus([idea.id], now);
    }

    for (const habit of snapshot.pending.filter((a) => a.source === "habit")) {
      await this.sendOnce(
        `habit:${habit.id}`,
        now,
        `Tôi để ý bạn hay làm việc này:\n${habit.payload.title}, ${cadence(habit.payload.cron!)}\nĐể tôi tự lên lịch từ giờ nhé?`,
        [decide(habit)],
      );
    }

    if (hour >= 7 && hour < 11 && (snapshot.agenda.length > 0 || snapshot.pending.length > 0)) {
      const waiting = snapshot.pending.slice(0, 5);
      await this.sendOnce(
        `morning:${today}`,
        now,
        `Chào buổi sáng.\n${this.agenda(snapshot, now)}${waiting.map((p) => `\n• ${describe(p, now)}`).join("")}`,
        waiting.map(decide),
      );
    }
    if (hour >= 8 && hour < 21) await this.nudge(today, now, snapshot);
    if (hour >= 21) await this.closeTheDay(today, now, snapshot);
    await this.reportResearch(now);
  }

  /** At most one stuck item a day, and the same item at most once a week. */
  private async nudge(today: number, now: Date, { stuck, slot }: AutopilotSnapshot) {
    const week = Math.floor(today / 7);
    for (const item of stuck) {
      const key = `nudge:${item.id}:${week}`;
      const [told] = await db.select().from(autopilotDeliveries).where(eq(autopilotDeliveries.key, key));
      if (told) continue;
      const why = item.reason === "postponed" ? `Bạn đã dời việc này ${item.count} lần` : `Việc này chờ đã ${item.count} ngày`;
      const at = when(slot.at, false, now);
      const sent = await this.sendOnce(
        `nudge-day:${today}`,
        now,
        `${why}:\n${item.title}\n\n${slot.learned ? `Bạn hay xong việc quanh giờ này, tôi xếp vào ${at} nhé?` : `Tôi xếp vào ${at} nhé?`} Hoặc bỏ hẳn, cũng không sao.`,
        [[{ text: `Xếp ${at}`, callback_data: `l:${item.id}` }], [{ text: "Bỏ hẳn", callback_data: `x:${item.id}` }]],
      );
      if (sent) await this.claim(key, now);
      return;
    }
  }

  private async closeTheDay(today: number, now: Date, snapshot: AutopilotSnapshot) {
    const items: LifeItemRow[] = await db.select().from(lifeItems).where(isNotNull(lifeItems.dueAt));
    const ofToday = items.filter((i) => localDay(i.dueAt!) === today);
    const done = ofToday.filter((i) => i.status === "done").length;
    const spent = ofToday.reduce((sum, i) => sum + (i.kind === "expense" ? (i.amountVnd ?? 0) : 0), 0);
    // Tonight's later items are not "left over" yet, and routines come back by themselves.
    const left = snapshot.agenda.filter(
      (i) => i.dueAt && !i.routineId && (i.allDay ? localDay(i.dueAt) <= today : i.dueAt <= now.toISOString()),
    );
    if (done + spent + left.length === 0) return;
    await this.sendOnce(
      `evening:${today}`,
      now,
      [
        "Khép lại hôm nay:",
        ...(done > 0 ? [`✓ Xong ${done} việc`] : []),
        ...(spent > 0 ? [`Chi ${money(spent)}`] : []),
        ...(left.length > 0 ? ["Còn lại:", ...left.slice(0, MAX_LINES).map((i) => `• ${i.title}`)] : []),
      ].join("\n"),
      left.length > 0 ? [[{ text: "Dời hết sang ngày mai", callback_data: `p:${today}` }]] : [],
    );
  }

  private async reportResearch(now: Date) {
    const started = await db
      .select({ runId: autopilotActions.runId })
      .from(autopilotActions)
      .where(
        and(
          eq(autopilotActions.kind, "research"),
          isNotNull(autopilotActions.runId),
          gte(autopilotActions.resolvedAt, new Date(now.getTime() - DAY_MS).toISOString()),
        ),
      );
    if (started.length === 0) return;
    const told = new Set(
      (
        await db
          .select()
          .from(autopilotDeliveries)
          .where(inArray(autopilotDeliveries.key, started.map((s) => `run:${s.runId}`)))
      ).map((d) => d.key),
    );
    for (const { runId } of started) {
      if (told.has(`run:${runId}`)) continue;
      const run = await getResearchRunById(runId!);
      if (run?.status === "failed") {
        await this.sendOnce(`run:${runId}`, now, `Nghiên cứu chưa thành công: ${short(run.query, 200)}`);
      } else if (run?.status === "completed" && run.report) {
        const body = `${run.report.title}\n\n${run.report.executiveSummary}`;
        const link = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
        await this.sendOnce(
          `run:${runId}`,
          now,
          `Nghiên cứu xong.\n\n${sanitizeUserFacingOutput(body).sanitized.slice(0, 3500)}${link ? `\n\nĐọc đủ: ${link}/runs/${runId}` : ""}`,
        );
      }
    }
  }

  async run(): Promise<never> {
    let failures = 0;
    for (;;) {
      try {
        // One message Telegram keeps refusing must not stop the bot from listening.
        await this.speakIfNeeded().catch((err: unknown) =>
          console.error("[autopilot-companion]", err instanceof Error ? err.message : String(err)),
        );
        // Long polling paces this loop, so reminders are at most POLL_SECONDS late.
        await this.pollOnce();
        failures = 0;
      } catch (err) {
        failures += 1;
        console.error("[autopilot-companion]", err instanceof Error ? err.message : String(err));
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, 2 ** failures * 1000)));
      }
    }
  }
}

export function resolveCompanionOptions(env: Record<string, string | undefined>): CompanionOptions | null {
  const token = env.NURA_AUTOPILOT_TELEGRAM_TOKEN?.trim();
  if (!token) return null;
  const owner = env.NURA_AUTOPILOT_TELEGRAM_CHAT_ID?.trim();
  if (!owner) return { token, ownerId: null };
  // Private chats have positive IDs; a group ID here would expose personal data.
  if (!/^[1-9]\d{0,15}$/.test(owner)) {
    throw new Error("NURA_AUTOPILOT_TELEGRAM_CHAT_ID must be the ID of a private chat.");
  }
  return { token, ownerId: Number(owner) };
}
