/**
 * Follows a research run from the chat thread that asked for it: a checklist that is
 * rewritten in place while the run works, then the result as a new message.
 * Polls the run record, so it works the same whichever queue executed the job.
 * The watch lives in this process: a restart drops it, the report stays in the workspace.
 */
import { getResearchRunById, type RunDetail } from "@/db/repository";
import { sanitizeUserFacingOutput } from "@/mastra/security/prompt-guard";
import type { EditMessage } from "./types";

export type FollowUpRun = Pick<RunDetail, "status" | "report"> &
  Partial<Pick<RunDetail, "plan" | "steps">>;

const POLL_MS = 4_000;
const MAX_WAIT_MS = 30 * 60_000;
/** Telegram rejects messages over 4096 characters. */
const MAX_MESSAGE_CHARS = 3_800;
const MAX_ITEMS = 5;

export interface DeliverRunResultDeps {
  loadRun?: (runId: string) => Promise<FollowUpRun | null>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const unrefSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** Report text comes from the web: it must never ping a person or a whole channel. */
function safeText(text: string, max: number): string {
  const { sanitized } = sanitizeUserFacingOutput(text, { fallback: "" });
  return clip(sanitized, max).replace(/@(?=[\p{L}\p{N}_])/gu, "@\u200b");
}

export function formatRunResult(run: FollowUpRun, runLink: string): string {
  const { report } = run;
  if (run.status === "cancelled") return `Lượt nghiên cứu này đã bị huỷ.\n${runLink}`;
  if (run.status !== "completed" || !report) {
    return `Tôi chưa nghiên cứu xong được câu này vì gặp lỗi giữa chừng. Bạn gửi lại giúp tôi nhé.\n${runLink}`;
  }

  const summary = safeText(report.executiveSummary, 1_200);
  const takeaways = report.keyTakeaways
    .slice(0, MAX_ITEMS)
    .map((t) => safeText(t, 250))
    .filter(Boolean);
  let message = [
    `**${safeText(report.title, 200)}**`,
    summary,
    takeaways.map((t) => `- ${t}`).join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  // Only sources the message really cites, so every [C#] shown can be opened.
  const cited = new Set((message.match(/\bC\d+\b/gi) ?? []).map((id) => id.toUpperCase()));
  const sources = report.citations.filter((c) => cited.has(c.id.toUpperCase()));
  let heading = "\n\n**Nguồn**";
  for (const c of sources) {
    const title = safeText(c.title, 100).replace(/[[\]]/g, "") || c.id;
    const url = c.url.replace(/\(/g, "%28").replace(/\)/g, "%29");
    const line = `${heading}\n- ${c.id}: [${title}](${url})`;
    if (message.length + line.length + runLink.length + 2 > MAX_MESSAGE_CHARS) break;
    message += line;
    heading = "";
  }
  return `${message}\n\n${runLink}`;
}

const STAGES = ["Lập kế hoạch", "Tìm nguồn", "Kiểm tra chéo", "Viết báo cáo"] as const;
const STAGE_OF: Partial<Record<RunDetail["status"], number>> = {
  queued: 0,
  planning: 0,
  researching: 1,
  critiquing: 2,
  synthesizing: 3,
  completed: STAGES.length,
};

/** The checklist shown while a run works; `null` when the run stopped early. */
export function formatProgress(run: FollowUpRun, runLink: string): string | null {
  const current = STAGE_OF[run.status];
  if (current === undefined) return null;
  const total = run.plan?.subQueries.length ?? 0;
  const finished = new Set(
    (run.steps ?? [])
      .filter((s) => s.stepName === "researcher" && s.status !== "running")
      .map((s) => s.subQueryId),
  ).size;
  const lines = STAGES.map((label, i) => {
    const mark = i < current ? "✅" : i === current ? "⏳" : "▫️";
    const count = i === 1 && current === 1 && total > 0 ? ` (${Math.min(finished, total)}/${total})` : "";
    return `${mark} ${label}${count}`;
  });
  return `${lines.join("\n")}\n\n${runLink}`;
}

/** Waits for the run to end, then replies once. Resolves without replying after `MAX_WAIT_MS`. */
export async function deliverRunResult(
  runId: string,
  runLink: string,
  reply: (message: string) => Promise<void>,
  deps: DeliverRunResultDeps = {},
  editProgress?: EditMessage,
): Promise<"delivered" | "timeout"> {
  const loadRun = deps.loadRun ?? getResearchRunById;
  const sleep = deps.sleep ?? unrefSleep;
  const now = deps.now ?? Date.now;
  const deadline = now() + MAX_WAIT_MS;
  let shown = "";
  while (now() < deadline) {
    await sleep(POLL_MS);
    // A busy database is not a failed run: try again on the next tick.
    const run = await loadRun(runId).catch(() => null);
    const progress = run && formatProgress(run, runLink);
    if (progress && progress !== shown) {
      shown = progress;
      // Progress is a courtesy: a failed edit must not cost the user the result.
      await editProgress?.(progress).catch(() => undefined);
    }
    if (run && ["completed", "failed", "cancelled"].includes(run.status)) {
      await reply(formatRunResult(run, runLink));
      return "delivered";
    }
  }
  return "timeout";
}
