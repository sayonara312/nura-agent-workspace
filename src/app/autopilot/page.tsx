"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Lock, Undo2, X } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace-shell";
import { useI18n } from "@/i18n/context";
import { previewCapture, splitCapture } from "@/mastra/autopilot/parser";
import type { ActionView, AutopilotSnapshot, TrustView } from "@/mastra/autopilot/service";
import { describeMemory } from "@/mastra/autopilot/memory";
import { itemLinks, missionLinks, missionName, type MissionLink } from "@/mastra/autopilot/missions";
import { needsContext } from "@/mastra/autopilot/context";
import { parseQuestion } from "@/mastra/autopilot/questions";
import { AUTOPILOT_TIME_ZONE } from "@/mastra/autopilot/time";
import type { ActionKind, ActionPayload, SpecialistId, UncertaintyReason } from "@/mastra/autopilot/types";

type Command =
  | { action: "capture"; text: string }
  | { action: "approve" | "reject" | "undo" | "schedule" | "drop" | "forget_phrase" | "forget_memory" | "approve_plan" | "reject_plan"; id: string }
  | { action: "backup" }
  | { action: "set_done"; id: string; done: boolean }
  | { action: "set_autonomy"; kind: ActionKind; auto: boolean };

const PANEL = "rounded-lg border border-line bg-surface";
const HEADING = "text-sm font-semibold text-ink";
const QUIET_BUTTON =
  "inline-flex items-center gap-1 rounded-md border border-line px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover disabled:opacity-50";

export default function AutopilotPage() {
  const { t, intlLocale } = useI18n();
  const a = t.autopilot;
  const [data, setData] = useState<AutopilotSnapshot | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<ActionPayload[]>([]);
  const [dropped, setDropped] = useState<{ id: string; title: string } | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const kindLabel: Record<ActionKind, string> = {
    event: a.kindEvent,
    task: a.kindTask,
    expense: a.kindExpense,
    note: a.kindNote,
    research: a.kindResearch,
    routine: a.kindRoutine,
    change: a.kindChange,
    memory: a.kindMemory,
  };
  const specialist: Record<SpecialistId, [name: string, does: string]> = {
    replan: [a.teamReplan, a.teamReplanDoes],
    prep: [a.teamPrep, a.teamPrepDoes],
    energy: [a.teamEnergy, a.teamEnergyDoes],
    money: [a.teamMoney, a.teamMoneyDoes],
    family: [a.teamFamily, a.teamFamilyDoes],
    health: [a.teamHealth, a.teamHealthDoes],
    learning: [a.teamLearning, a.teamLearningDoes],
    people: [a.teamPeople, a.teamPeopleDoes],
    ideas: [a.teamIdeas, a.teamIdeasDoes],
  };
  const reasonLabel: Record<UncertaintyReason, string> = {
    ambiguous_hour: a.reasonAmbiguousHour,
    time_passed: a.reasonTimePassed,
    in_past: a.reasonInPast,
    amount_only: a.reasonAmountOnly,
    missing_day: a.reasonMissingDay,
    not_new: a.reasonNotNew,
    rephrased: a.reasonRephrased,
    mentions_existing: a.reasonMentionsExisting,
  };

  const money = (value: number) => `${value.toLocaleString(intlLocale)}đ`;
  const when = (iso: string, allDay: boolean) =>
    new Date(iso).toLocaleString(intlLocale, {
      timeZone: AUTOPILOT_TIME_ZONE,
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      ...(allDay ? {} : { hour: "2-digit", minute: "2-digit" }),
    });

  /** "0 21 * * 1,3" → "21:00 · T2, T4"; the parser only produces this shape. */
  function cadence(cron: string): string {
    const [minute, hour, date, month, weekdays] = cron.split(" ");
    const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
    const unit = (value: "day" | "month" | "year") =>
      new Intl.NumberFormat(intlLocale, { style: "unit", unit: value, unitDisplay: "long" })
        .formatToParts(1)
        .find((p) => p.type === "unit")?.value ?? value;
    if (month !== "*") {
      const day = new Date(Date.UTC(2024, Number(month) - 1, Number(date)));
      return `${time} · ${day.toLocaleDateString(intlLocale, { day: "numeric", month: "numeric", timeZone: "UTC" })} / ${unit("year")}`;
    }
    if (date !== "*") return `${time} · ${date} / ${unit("month")}`;
    if (weekdays === "*") return `${time} / ${unit("day")}`;
    const names = weekdays
      .split(",")
      // 2023-01-01 was a Sunday, matching cron's 0.
      .map((d) => new Date(Date.UTC(2023, 0, 1 + Number(d))).toLocaleDateString(intlLocale, { weekday: "short", timeZone: "UTC" }));
    return `${time} · ${names.join(", ")}`;
  }

  function facts(p: ActionPayload): string {
    if (p.memory) return describeMemory(p.memory);
    if (p.kind === "change") {
      if (!p.change) return a.changePreview;
      const { op, target, before } = p.change;
      if (target === "routine") return `${a.wholeSeries} · ${cadence(p.cron!)}`;
      const from = before.dueAt ? when(before.dueAt, before.allDay) : a.noDue;
      return op === "move" ? `${from} → ${when(p.dueAt!, p.allDay)}` : from;
    }
    return [
      p.amountVnd ? money(p.amountVnd) : null,
      p.dueAt ? when(p.dueAt, p.allDay) : null,
      p.cron ? cadence(p.cron) : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/autopilot", { cache: "no-store", signal });
      if (res.status === 403) setForbidden(true);
      else if (res.ok) setData((await res.json()) as AutopilotSnapshot);
      else setError("load");
    } catch {
      if (!signal?.aborted) setError("load");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await load(controller.signal);
    })();
    const refresh = () => {
      if (document.visibilityState === "visible") void load(controller.signal);
    };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  async function send(command: Command): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/autopilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      const body = (await res.json().catch(() => null)) as { snapshot?: AutopilotSnapshot; answers?: string[]; error?: string } | null;
      if (!res.ok || !body?.snapshot) {
        setError(body?.error ?? a.failed);
        return false;
      }
      setData(body.snapshot);
      if (command.action === "capture") setAnswers(body.answers ?? []);
      return true;
    } catch {
      setError(a.failed);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function capture() {
    if (!text.trim() || busy) return;
    if (await send({ action: "capture", text })) {
      setText("");
      setPreview([]);
    }
  }

  function focusLine(snapshot: AutopilotSnapshot): { label: string; body: string } {
    const { focus } = snapshot.briefing;
    if (focus.type === "conflict") {
      return { label: a.focusConflict, body: `${focus.titles.join(" + ")} · ${when(focus.at, false)}` };
    }
    if (focus.type === "overdue") {
      return { label: a.focusOverdue, body: focus.count > 1 ? `${focus.title} (+${focus.count - 1})` : focus.title };
    }
    if (focus.type === "next") {
      return { label: a.focusNext, body: `${focus.title} · ${when(focus.at, focus.allDay)}` };
    }
    return { label: "", body: a.focusClear };
  }

  function label(p: ActionPayload): string {
    if (p.mission) return p.mission.name ?? missionName(p.mission.id);
    if (!p.change) return kindLabel[p.kind];
    return { cancel: a.opCancel, move: a.opMove, done: a.opDone }[p.change.op];
  }

  function lookNow(links: readonly MissionLink[]) {
    if (links.length === 0) return null;
    return (
      <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-ink-faint">
        {a.missionNow}
        {links.map((link) => (
          <a
            key={link.name}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-accent underline underline-offset-2"
          >
            {link.name}
          </a>
        ))}
      </p>
    );
  }

  const slots = (template: string) => template.replace("{x}", a.slotItem).replace("{t}", a.slotTime);

  function outcome(action: ActionView): string {
    if (action.status === "rejected") return action.decidedBy === "auto" ? a.statusClosed : a.statusRejected;
    if (action.status === "undone") return a.statusUndone;
    return action.decidedBy === "auto" ? a.byAuto : a.byHuman;
  }

  function trustRow(trust: TrustView) {
    const locked = trust.level === "always_ask";
    return (
      <li key={trust.kind} className="px-4 py-3">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <span className="text-sm text-ink">{kindLabel[trust.kind]}</span>
          {trust.canGrant ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => send({ action: "set_autonomy", kind: trust.kind, auto: true })}
              className="rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {a.grant}
            </button>
          ) : trust.level === "auto" ? (
            <span className="flex items-center gap-2 text-xs font-medium text-accent">
              {a.levelAuto}
              <button
                type="button"
                disabled={busy}
                onClick={() => send({ action: "set_autonomy", kind: trust.kind, auto: false })}
                className={QUIET_BUTTON}
              >
                {a.revoke}
              </button>
            </span>
          ) : (
            <span className="flex items-center gap-1 text-xs text-ink-faint">
              {locked && <Lock className="h-3 w-3" aria-hidden />}
              {locked ? a.levelAlwaysAsk : `${a.levelAsk} · ${trust.streak}/${trust.required}`}
            </span>
          )}
        </div>
        {!locked && trust.level === "ask" && (
          <div className="mt-1.5 flex gap-1" aria-hidden>
            {Array.from({ length: trust.required }, (_, i) => (
              <span
                key={i}
                className={`h-1 flex-1 rounded-full ${i < trust.streak ? "bg-accent" : "bg-line"}`}
              />
            ))}
          </div>
        )}
      </li>
    );
  }

  const focus = data ? focusLine(data) : null;

  return (
    <WorkspaceShell>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8">
        <h1 className="text-xl font-semibold tracking-tight text-ink">{a.title}</h1>
        <p className="mt-1 text-sm text-ink-muted">{a.subtitle}</p>

        {forbidden ? (
          <p className="mt-6 rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn-text">{a.forbidden}</p>
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void capture();
              }}
              className={`mt-6 p-3 focus-within:border-accent ${PANEL}`}
            >
              <textarea
                value={text}
                rows={2}
                maxLength={4000}
                aria-label={a.title}
                placeholder={a.placeholder}
                onChange={(e) => {
                  setText(e.target.value);
                  const now = new Date();
                  const things = splitCapture(e.target.value).filter((s) => !parseQuestion(s, now) && !needsContext(s));
                  setPreview(previewCapture(things.join("\n"), now));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void capture();
                  }
                }}
                className="w-full resize-none bg-transparent px-1 text-base text-ink placeholder:text-ink-placeholder focus:outline-none"
              />
              {preview.length > 0 && (
                <ul className="mb-3 space-y-1 border-t border-line-subtle pt-2">
                  {preview.map((p, i) => (
                    <li key={i} className="flex flex-wrap items-baseline gap-x-2 px-1 text-xs text-ink-muted">
                      <span className="font-medium text-accent">{kindLabel[p.kind]}</span>
                      <span className="text-ink">{p.title}</span>
                      <span>{facts(p)}</span>
                      {p.reasons.map((r) => (
                        <span key={r} className="text-warn-text">{reasonLabel[r]}</span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex items-center justify-between gap-3">
                <span className="px-1 text-xs text-ink-faint">{a.hint}</span>
                <button
                  type="submit"
                  disabled={busy || !text.trim()}
                  className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {a.send}
                </button>
              </div>
            </form>

            {answers.length > 0 && (
              <div role="status" className="mt-3 space-y-1 rounded-lg bg-accent-tint px-4 py-3 text-sm text-ink">
                {answers.map((line, i) => (
                  <p key={i} className="whitespace-pre-line break-words">{line}</p>
                ))}
              </div>
            )}

            {error && (
              <p role="alert" className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger-text">
                {error === "load" ? a.failed : error}
              </p>
            )}

            {!data || !focus ? (
              !error && <p className="mt-8 text-sm text-ink-faint">{t.common.loading}</p>
            ) : (
              <>
                <div className="mt-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
                  <div className="min-w-0">
                    {focus.label && <p className="text-xs text-ink-faint">{focus.label}</p>}
                    <p className="text-lg font-semibold text-ink">{focus.body}</p>
                  </div>
                  <dl className="flex gap-6 text-xs text-ink-faint">
                    <div>
                      <dt>{a.spent}</dt>
                      <dd className="text-sm font-medium tabular-nums text-ink">{money(data.briefing.spentThisMonth)}</dd>
                    </div>
                    <div>
                      <dt>{a.spentBefore}</dt>
                      <dd className="text-sm font-medium tabular-nums text-ink-muted">{money(data.briefing.spentLastMonthToDate)}</dd>
                    </div>
                  </dl>
                </div>

                <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
                  <div className="space-y-6">
                    <section>
                      <h2 className={HEADING}>{a.pendingTitle}</h2>
                      {[...new Map(data.pending.flatMap((p) => (p.payload.plan ? [[p.payload.plan.id, p.payload.plan.goal] as const] : [])))].map(
                        ([planId, goal]) => (
                          <div key={planId} className="mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-accent-tint px-4 py-3">
                            <p className="min-w-0 flex-1 basis-48 break-words text-sm font-medium text-ink">
                              <span className="block text-xs text-accent">{a.planBadge}</span>
                              {goal}
                            </p>
                            <div className="flex gap-2">
                              <button type="button" disabled={busy} onClick={() => send({ action: "reject_plan", id: planId })} className={QUIET_BUTTON}>
                                <X className="h-3.5 w-3.5" aria-hidden />
                                {a.planReject}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => send({ action: "approve_plan", id: planId })}
                                className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden />
                                {a.planApprove}
                              </button>
                            </div>
                          </div>
                        ),
                      )}
                      {data.pending.length === 0 ? (
                        <p className="mt-2 text-sm text-ink-faint">{a.pendingEmpty}</p>
                      ) : (
                        <ul className={`mt-2 divide-y divide-line-subtle ${PANEL}`}>
                          {data.pending.map((action) => (
                            <li key={action.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                              <div className="min-w-0 flex-1 basis-48">
                                {action.payload.by && (
                                  <p className="text-xs font-medium text-accent">{specialist[action.payload.by.id][0]}</p>
                                )}
                                {action.source === "habit" && (
                                  <p className="text-xs font-medium text-accent">{a.habitBadge}</p>
                                )}
                                <p className="break-words text-sm font-medium text-ink">{action.payload.title}</p>
                                <p className="text-xs text-ink-faint">
                                  {[label(action.payload), facts(action.payload)].filter(Boolean).join(" · ")}
                                </p>
                                {!action.payload.mission && itemLinks(action.payload.title, new Date(data.now)).length > 0 && ["routine", "event", "task"].includes(action.kind) && (
                                  <p className="mt-1 text-xs text-ink-muted">{a.missionLater}</p>
                                )}
                                {action.payload.mission && (
                                  <>
                                    {action.payload.mission.memory && (
                                      <p className="mt-1 text-xs font-medium text-ink">{action.payload.mission.memory}</p>
                                    )}
                                    <p className="mt-1 text-xs text-ink-muted">{action.payload.mission.plan}</p>
                                    {lookNow(missionLinks(action.payload.mission, new Date(data.now)))}
                                  </>
                                )}
                                {action.payload.phrase && !data.phrases.some((p) => p.pattern === action.payload.phrase!.pattern) && (
                                  <p className="mt-1 text-xs text-ink-muted">{a.phraseLearns}</p>
                                )}
                                {action.payload.by && (
                                  <p className="mt-1 text-xs text-ink-muted">{action.payload.by.why}</p>
                                )}
                                {action.payload.reasons.map((r) => (
                                  <p key={r} className="text-xs text-warn-text">{reasonLabel[r]}</p>
                                ))}
                              </div>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => send({ action: "reject", id: action.id })}
                                  className={QUIET_BUTTON}
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden />
                                  {t.common.reject}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => send({ action: "approve", id: action.id })}
                                  className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5" aria-hidden />
                                  {t.common.approve}
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    {(data.stuck.length > 0 || dropped) && (
                      <section>
                        <h2 className={HEADING}>{a.stuckTitle}</h2>
                        {data.stuck.length > 0 && (
                          <ul className={`mt-2 divide-y divide-line-subtle ${PANEL}`}>
                            {data.stuck.map((item) => (
                              <li key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                                <div className="min-w-0 flex-1 basis-48">
                                  <p className="break-words text-sm font-medium text-ink">{item.title}</p>
                                  <p className="text-xs text-ink-faint">
                                    {item.reason === "postponed" ? a.stuckPostponed : a.stuckWaiting}: {item.count}
                                    {data.slot.learned && ` · ${a.slotLearned}`}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={async () => {
                                      if (await send({ action: "drop", id: item.id })) setDropped(item);
                                    }}
                                    className={QUIET_BUTTON}
                                  >
                                    {a.drop}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => send({ action: "schedule", id: item.id })}
                                    className="rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                                  >
                                    {a.scheduleAt} {when(data.slot.at, false)}
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                        {dropped && (
                          <p role="status" className="mt-2 flex items-center gap-3 text-xs text-ink-muted">
                            <span className="min-w-0 break-words">{a.dropped}: {dropped.title}</span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                if (await send({ action: "set_done", id: dropped.id, done: false })) setDropped(null);
                              }}
                              className={QUIET_BUTTON}
                            >
                              <Undo2 className="h-3.5 w-3.5" aria-hidden />
                              {a.restore}
                            </button>
                          </p>
                        )}
                      </section>
                    )}

                    <section>
                      <h2 className={HEADING}>{a.agendaTitle}</h2>
                      {data.agenda.length === 0 ? (
                        <p className="mt-2 text-sm text-ink-faint">{a.agendaEmpty}</p>
                      ) : (
                        <ul className={`mt-2 divide-y divide-line-subtle ${PANEL}`}>
                          {data.agenda.map((item) => {
                            const late = item.dueAt !== null && item.dueAt <= data.now;
                            return (
                              <li key={item.id} className="flex items-center gap-3 px-4 py-2.5">
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`${a.markDone}: ${item.title}`}
                                  onClick={() => send({ action: "set_done", id: item.id, done: true })}
                                  className="group flex h-8 w-8 shrink-0 items-center justify-center"
                                >
                                  <span className="flex h-4.5 w-4.5 items-center justify-center rounded border border-line-strong text-transparent group-hover:border-accent group-hover:text-accent">
                                    <Check className="h-3 w-3" aria-hidden />
                                  </span>
                                </button>
                                <div className="min-w-0 flex-1 break-words text-sm text-ink">
                                  {item.title}
                                  {lookNow(itemLinks(item.title, new Date(data.now)))}
                                </div>
                                <span className={`shrink-0 text-xs tabular-nums ${late ? "text-danger-text" : "text-ink-faint"}`}>
                                  {late && `${a.overdue} · `}
                                  {item.dueAt ? when(item.dueAt, item.allDay) : a.noDue}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>

                    <section>
                      <h2 className={HEADING}>{a.activityTitle}</h2>
                      {data.activity.length === 0 ? (
                        <p className="mt-2 text-sm text-ink-faint">{a.activityEmpty}</p>
                      ) : (
                        <ul className="mt-2 divide-y divide-line-subtle">
                          {data.activity.map((action) => (
                            <li key={action.id} className="flex min-h-11 items-center gap-3 py-1.5 text-xs">
                              <span className="min-w-0 flex-1 break-words text-ink-muted">
                                {action.payload.title}
                                <span className="text-ink-faint">
                                  {" "}· {label(action.payload)} · {outcome(action)}
                                </span>
                              </span>
                              {action.runId && (
                                <Link href={`/runs/${action.runId}`} className="shrink-0 text-accent hover:underline">
                                  {a.openRun}
                                </Link>
                              )}
                              {action.status === "executed" && action.kind !== "research" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => send({ action: "undo", id: action.id })}
                                  className={QUIET_BUTTON}
                                >
                                  <Undo2 className="h-3.5 w-3.5" aria-hidden />
                                  {a.undo}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  </div>

                  <aside className="space-y-6">
                    <section>
                      <h2 className={HEADING}>{a.trustTitle}</h2>
                      <p className="mt-1 text-xs text-ink-faint">{a.trustHint}</p>
                      <ul className={`mt-2 divide-y divide-line-subtle ${PANEL}`}>{data.trust.map(trustRow)}</ul>
                    </section>

                    <section>
                      <h2 className={HEADING}>{a.teamTitle}</h2>
                      <p className="mt-1 text-xs text-ink-faint">{a.teamHint}</p>
                      <ul className="mt-2 space-y-2">
                        {data.team.map((member) => (
                          <li key={member.id} className="flex items-baseline justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm text-ink">{specialist[member.id][0]}</p>
                              <p className="text-xs text-ink-faint">{specialist[member.id][1]}</p>
                            </div>
                            <span className="shrink-0 text-xs text-ink-faint">
                              {member.quiet
                                ? a.teamQuiet
                                : member.proposed > 0 && `${member.accepted}/${member.proposed} ${a.teamAccepted}`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>

                    <section>
                      <h2 className={HEADING}>{a.routinesTitle}</h2>
                      {data.routines.length === 0 ? (
                        <p className="mt-2 text-sm text-ink-faint">{a.routinesEmpty}</p>
                      ) : (
                        <ul className="mt-2 space-y-2">
                          {data.routines.map((routine) => (
                            <li key={routine.id} className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="break-words text-sm text-ink">{routine.title}</p>
                                <p className="text-xs text-ink-faint">{cadence(routine.cronExpression)}</p>
                              </div>
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`${t.common.delete}: ${routine.title}`}
                                onClick={() => send({ action: "undo", id: routine.id })}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-faint hover:bg-surface-hover hover:text-danger-text disabled:opacity-50"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    <section>
                      <h2 className={HEADING}>{a.memoryTitle}</h2>
                      <p className="mt-1 text-xs text-ink-faint">{a.memoryHint}</p>
                      {data.memory.length > 0 && (
                        <ul className="mt-2 space-y-2">
                          {data.memory.map(({ id, memory }) => (
                            <li key={id} className="flex items-start justify-between gap-3 text-sm">
                              <span className="min-w-0 break-words text-ink">{describeMemory(memory)}</span>
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`${a.memoryForget}: ${describeMemory(memory)}`}
                                title={a.memoryForget}
                                onClick={() => void send({ action: "forget_memory", id })}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-faint hover:text-ink"
                              >
                                ×
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    <section>
                      <h2 className={HEADING}>{a.baseTitle}</h2>
                      <ul className="mt-2 space-y-2 text-sm">
                        <li className="flex items-center justify-between gap-3">
                          <span className="min-w-0 text-ink-muted">
                            {a.baseBackup}
                            <span className="block text-xs text-ink-faint">{data.foundation.backup ?? a.baseNoBackup}</span>
                          </span>
                          <button type="button" disabled={busy} onClick={() => void send({ action: "backup" })} className={QUIET_BUTTON}>
                            {a.baseBackupNow}
                          </button>
                        </li>
                        {(
                          [
                            [a.baseRules, true, ""],
                            [a.baseSearch, data.foundation.search, "TAVILY_API_KEY + AI key"],
                            [a.baseAi, data.foundation.ai, "NURA_AUTOPILOT_AI=on"],
                            [a.baseTelegram, data.foundation.telegram, "NURA_AUTOPILOT_TELEGRAM_*"],
                          ] as const
                        ).map(([name, on, how]) => (
                          <li key={name} className="flex items-start justify-between gap-3">
                            <span className="min-w-0 break-words text-ink-muted">
                              {name}
                              {!on && <span className="block break-all text-xs text-ink-faint">{how}</span>}
                            </span>
                            <span className={`shrink-0 text-xs font-medium ${on ? "text-accent" : "text-ink-faint"}`}>{on ? a.baseOn : a.baseOff}</span>
                          </li>
                        ))}
                      </ul>
                    </section>

                    {data.phrases.length > 0 && (
                      <section>
                        <h2 className={HEADING}>{a.phrasesTitle}</h2>
                        <p className="mt-1 text-xs text-ink-faint">{a.phrasesHint}</p>
                        <ul className="mt-2 space-y-2">
                          {data.phrases.map((phrase) => (
                            <li key={phrase.id} className="flex items-start justify-between gap-3 text-sm">
                              <span className="min-w-0 break-words text-ink-muted">
                                {slots(phrase.pattern)} <span className="text-ink-faint">{a.phraseMeans}</span>{" "}
                                <span className="text-ink">{slots(phrase.meaning)}</span>
                              </span>
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`${a.phraseForget}: ${slots(phrase.pattern)}`}
                                title={a.phraseForget}
                                onClick={() => void send({ action: "forget_phrase", id: phrase.id })}
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-faint hover:text-ink"
                              >
                                ×
                              </button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}

                    {data.notes.length > 0 && (
                      <section>
                        <h2 className={HEADING}>{a.notesTitle}</h2>
                        <ul className="mt-2 space-y-1.5">
                          {data.notes.map((note) => (
                            <li key={note.id} className="break-words text-sm text-ink-muted">{note.title}</li>
                          ))}
                        </ul>
                      </section>
                    )}
                  </aside>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
