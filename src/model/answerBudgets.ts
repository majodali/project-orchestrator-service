/**
 * The service's answer budgets (P2-N081 §5, D237): the named maximum
 * size of the bounded part of one tool answer, enforced by the
 * service and measured by a test. This is the one module that names a
 * budget; nothing else does.
 *
 * A budget is measured as UTF-8 bytes of `JSON.stringify(answer, null,
 * 2)` — the text `ok()` sends every caller, whichever half of the
 * answer its client reads (src/stateTools.ts).
 */

export function answerBytes(answer: unknown): number {
  return Buffer.byteLength(JSON.stringify(answer, null, 2), "utf8");
}

export interface AnswerBudget {
  /** What the specification's table (docs/specs/p2-n081-bounded-answers.md) calls it. */
  readonly label: string;
  /** `null`: no budget — the caller asked for the whole answer. */
  readonly bytes: number | null;
}

/** The four answer shapes the specification's table names, in the
 * table's order. */
export const ANSWER_BUDGETS = {
  /** `task_next` and `task_open`: the whole answer, less the claimed
   * node's own record. */
  claimEnvelope: {
    label: "the claim's envelope",
    bytes: 24 * 1024,
  },
  /** Bare `plan_read`'s `nodes`: bytes per node. */
  nodeIndex: {
    label: "the node index",
    bytes: 200,
  },
  /** Every write tool that is not a claim (`task_open` and
   * `task_close` answer through the claim's envelope instead). */
  writeAnswer: {
    label: "a write answer",
    bytes: 4 * 1024,
  },
  /** `plan_read` with `node`, and with `detail: true`: the caller
   * asked for that. */
  nodeDetail: {
    label: "plan_read with node, or with detail: true",
    bytes: null,
  },
  /** `preview_read`'s own answer (P2-N127, criterion 6): a reading,
   * plus a named call's own result. */
  previewReading: {
    label: "preview_read's answer",
    bytes: 16 * 1024,
  },
  /** A reading nested in a claim's `preview[]` entry (P2-N127,
   * criterion 8): no named call, so far smaller than `previewReading`. */
  claimReading: {
    label: "a reading nested in a verify claim's preview entry",
    bytes: 1024,
  },
  /** `run_read`'s `measures` block alone (P6-N011, child A, criterion
   * 10, F7): reduced in a fixed order over the budget, `shortened`
   * saying what was cut, as `claimEnvelope` does. */
  runFigures: {
    label: "the figures block of a run_read answer",
    bytes: 16 * 1024,
  },
} as const satisfies Record<string, AnswerBudget>;

export type AnswerShape = keyof typeof ANSWER_BUDGETS;
