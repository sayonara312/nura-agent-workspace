import { z } from "zod";

export const ACTION_KINDS = ["event", "task", "expense", "note", "research", "routine"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const UNCERTAINTY_REASONS = [
  "ambiguous_hour",
  "time_passed",
  "in_past",
  "amount_only",
  "missing_day",
  "not_new",
] as const;
export type UncertaintyReason = (typeof UNCERTAINTY_REASONS)[number];

export const MAX_AMOUNT_VND = 1_000_000_000_000;

/** One structured intent. `reasons` is non-empty exactly when a human must check it. */
export const actionPayloadSchema = z.object({
  kind: z.enum(ACTION_KINDS),
  title: z.string().min(1).max(200),
  dueAt: z.iso.datetime().nullable(),
  allDay: z.boolean(),
  amountVnd: z.number().int().positive().max(MAX_AMOUNT_VND).nullable(),
  cron: z.string().max(80).nullable(),
  reasons: z.array(z.enum(UNCERTAINTY_REASONS)).max(UNCERTAINTY_REASONS.length),
});
export type ActionPayload = z.infer<typeof actionPayloadSchema>;
