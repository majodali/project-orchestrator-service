/**
 * The watch's own shapes (P5-N033, "The watch"; docs/specs/
 * p5-n033-watches-and-triager.md, "The three tools" and "The five
 * conditions"): the condition a `watch_set` takes, and the watch
 * identifier. Nothing here is written to `orchestration/state.json` —
 * a watch lives in the journal alone (src/watch/ledger.ts).
 */

import { z } from "zod";

import {
  STAGES,
  TASK_STATUSES,
  type Stage,
  type TaskStatus,
} from "../model/schema.js";

/** A watch's identifier, `WA-` upward (`W-` is the methodology's own
 * rule prefix, D337). */
export const WATCH_ID = /^WA-\d{3,}$/;

/** A task-close status: every `TaskStatus` but `open`, the only ones
 * a close ever records. */
export const CLOSE_STATUSES = TASK_STATUSES.filter(
  (s) => s !== "open",
) as readonly Exclude<TaskStatus, "open">[];

/** A watch lives at most this many hours, short enough that P2-N025's
 * bounded journal cannot trim a live one (specification, "The
 * records"). */
export const WATCH_MAX_LIFETIME_HOURS = 24;

/** A woken session's `watch_list` answers a fired watch for this long
 * after it fires (specification, criterion 7). */
export const WATCH_FIRED_WINDOW_HOURS = 6;

export const watchConditionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stage"),
    stages: z.array(z.enum(STAGES)).min(1),
  }),
  z.object({
    type: z.literal("task"),
    status: z.enum(CLOSE_STATUSES as [string, ...string[]]).optional(),
  }),
  z.object({ type: z.literal("decision") }),
  z.object({ type: z.literal("pull-request") }),
  z.object({
    type: z.literal("quiet"),
    minutes: z.number().int().positive(),
  }),
]);

export type WatchCondition = z.infer<typeof watchConditionSchema>;

/** One sentence describing a condition, for the journal and a
 * `watch_list` answer. */
export function describeCondition(condition: WatchCondition): string {
  switch (condition.type) {
    case "stage":
      return `reaches ${condition.stages.join(" or ")}`;
    case "task":
      return condition.status
        ? `a task closes ${condition.status}`
        : "a task opens or closes";
    case "decision":
      return "a decision opens or closes";
    case "pull-request":
      return "a pull request merges or its checks finish";
    case "quiet":
      return `nothing is written for ${condition.minutes} minutes`;
  }
}

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}
