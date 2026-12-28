import { z } from "zod";

export const ACTION_KINDS = ["event", "task", "expense", "note", "research", "routine", "change", "memory"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const UNCERTAINTY_REASONS = [
  "ambiguous_hour",
  "time_passed",
  "in_past",
  "amount_only",
  "missing_day",
  "not_new",
  "rephrased",
  "mentions_existing",
] as const;
export type UncertaintyReason = (typeof UNCERTAINTY_REASONS)[number];

export const MAX_AMOUNT_VND = 1_000_000_000_000;

export const SPECIALIST_IDS = ["replan", "prep", "energy", "money", "family", "health", "learning", "people", "ideas"] as const;
export type SpecialistId = (typeof SPECIALIST_IDS)[number];

export const MISSION_IDS = [
  "deal", "travel", "food", "housing", "service", "health", "job", "paperwork", "learn", "event", "price", "howto", "product", "general",
] as const;
export type MissionId = (typeof MISSION_IDS)[number];

/** A change to something that already exists, with what undo needs to restore it. */
const changeSchema = z.object({
  op: z.enum(["cancel", "move", "done"]),
  target: z.enum(["item", "routine"]),
  targetId: z.string().min(1).max(120),
  /** Alternatives for one sentence share a group: choosing one closes the others. */
  group: z.string().max(60),
  before: z.object({
    dueAt: z.string().nullable(),
    allDay: z.boolean(),
    postponedCount: z.number().int(),
    createdAt: z.string(),
  }),
});
export type ItemChange = z.infer<typeof changeSchema>;

/** Something the user wants kept: a fact about them, or a kind of search they taught. */
export const memorySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fact"), topic: z.string().min(1).max(20), value: z.string().min(1).max(120) }),
  z.object({
    type: z.literal("skill"),
    name: z.string().min(3).max(60),
    check: z.string().min(2).max(200),
    avoid: z.string().max(200),
    place: z.boolean(),
  }),
]);
export type Memory = z.infer<typeof memorySchema>;

/** One structured intent. `reasons` is non-empty exactly when a human must check it. */
export const actionPayloadSchema = z.object({
  kind: z.enum(ACTION_KINDS),
  title: z.string().min(1).max(200),
  dueAt: z.iso.datetime().nullable(),
  allDay: z.boolean(),
  amountVnd: z.number().int().positive().max(MAX_AMOUNT_VND).nullable(),
  cron: z.string().max(80).nullable(),
  reasons: z.array(z.enum(UNCERTAINTY_REASONS)).max(UNCERTAINTY_REASONS.length),
  change: changeSchema.optional(),
  memory: memorySchema.optional(),
  /** The template this came from or would teach; approving keeps it, refusing forgets it. */
  phrase: z.object({ pattern: z.string().min(1).max(200), meaning: z.string().min(1).max(200) }).optional(),
  /** Steps of one plan share an id, so they can be approved together. */
  plan: z.object({ id: z.string().min(1).max(60), goal: z.string().min(1).max(200), before: z.number().int() }).optional(),
  /** Something to find out in the world: what the user sees (`plan`) and what the researchers get (`brief`). */
  mission: z
    .object({
      id: z.enum(MISSION_IDS),
      name: z.string().min(1).max(80).optional(),
      topic: z.string().min(1).max(200),
      place: z.string().max(60).nullable(),
      budget: z.string().max(40).nullable(),
      plan: z.string().max(900),
      brief: z.string().max(1600),
      /** From the user's own spending; shown to them and never sent out. */
      memory: z.string().max(300).nullable().default(null),
      tracks: z.number().int().min(1).max(3),
    })
    .optional(),
  /** Set when a specialist proposed this, with its reason in plain words. */
  by: z.object({ id: z.enum(SPECIALIST_IDS), why: z.string().min(1).max(500) }).optional(),
});
export type ActionPayload = z.infer<typeof actionPayloadSchema>;
