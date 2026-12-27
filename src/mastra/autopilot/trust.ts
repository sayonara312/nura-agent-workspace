/**
 * Earned autonomy. Three rules, enforced here and nowhere else:
 * 1. A kind unlocks only after REQUIRED_STREAK human approvals in a row.
 * 2. Unlocking never happens by itself: the user has to grant it.
 * 3. One undo removes the grant and restarts the streak.
 */
import type { ActionKind } from "./types";

export const REQUIRED_STREAK = 5;

/** Memory shapes every later answer, research spends money, routines keep acting later, and a change touches what the user already has. */
export const ALWAYS_ASK: ReadonlySet<ActionKind> = new Set(["research", "routine", "change", "memory"]);

export interface TrustEvidence {
  status: "pending" | "executed" | "rejected" | "undone";
  decidedBy: "human" | "auto" | null;
}

/** `history` must be ordered by most recently resolved first. */
export function approvalStreak(history: readonly TrustEvidence[]): number {
  let streak = 0;
  for (const action of history) {
    // Closed by the system (expired, corrected, another option chosen): not a verdict.
    if (action.status === "rejected" && action.decidedBy === "auto") continue;
    if (action.status === "rejected" || action.status === "undone") break;
    if (action.status === "executed" && action.decidedBy === "human") streak += 1;
  }
  return streak;
}

export function canGrant(kind: ActionKind, streak: number): boolean {
  return !ALWAYS_ASK.has(kind) && streak >= REQUIRED_STREAK;
}

export function runsWithoutAsking(kind: ActionKind, granted: boolean, reasons: readonly string[]): boolean {
  return granted && !ALWAYS_ASK.has(kind) && reasons.length === 0;
}
