/**
 * The review settings: `orchestration/orchestrator.json`'s `review`
 * section, read from the coordinating repository the same way
 * `src/fire/settings.ts`, `src/watch/settings.ts`,
 * `src/triager/settings.ts` and `src/measure/settings.ts` read their
 * own sections of the same file (P6-N009, child A1).
 *
 * Absent, malformed, or wrongly typed values all parse to the
 * defaults: `withholdWorkerAccount` off, so a verify claim answers
 * exactly what P2-N087 answers today until the owner turns this on.
 * Never throws.
 */

export interface ReviewSettings {
  /** On, a verify claim carries the diff and the node's documents and
   * withholds the worker's account (the pull request's description
   * and every execute task's summary) instead. Off, as shipped and in
   * this project's own file, the claim is unchanged from P2-N087. */
  readonly withholdWorkerAccount: boolean;
  /** The cap, in UTF-8 bytes, on `patch`. */
  readonly diffBytes: number;
  /** The cap, in UTF-8 bytes, on each of `criteria.plan` and
   * `criteria.spec`. */
  readonly documentBytes: number;
}

export const DEFAULT_DIFF_BYTES = 40_000;
export const DEFAULT_DOCUMENT_BYTES = 20_000;

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  withholdWorkerAccount: false,
  diffBytes: DEFAULT_DIFF_BYTES,
  documentBytes: DEFAULT_DOCUMENT_BYTES,
};

/** What a withheld value is replaced with: the pull request's own
 * `description`, and the `summary` of every `execute` task on the
 * verified node — marked withheld rather than dropped, so neither
 * field's key ever moves with the setting. */
export const WITHHELD = "withheld";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveOrDefault(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

/** Parses `orchestration/orchestrator.json`'s text into the review
 * settings, or the defaults when `text` is `null` (the file does not
 * exist yet), is not valid JSON, or carries no `review` section.
 * Never throws. */
export function parseReviewSettings(text: string | null): ReviewSettings {
  if (text === null) return DEFAULT_REVIEW_SETTINGS;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return DEFAULT_REVIEW_SETTINGS;
  }
  if (!isRecord(raw)) return DEFAULT_REVIEW_SETTINGS;
  const review = raw.review;
  if (!isRecord(review)) return DEFAULT_REVIEW_SETTINGS;
  return {
    withholdWorkerAccount: review.withholdWorkerAccount === true,
    diffBytes: positiveOrDefault(review.diffBytes, DEFAULT_DIFF_BYTES),
    documentBytes: positiveOrDefault(
      review.documentBytes,
      DEFAULT_DOCUMENT_BYTES,
    ),
  };
}
