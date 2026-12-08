/**
 * Parses the journal's `service-error` lines (node P2-N266,
 * specification §4): `src/model/writeLog.ts` builds and appends them;
 * this module only reads them back. Parsing only, no I/O — mirrors
 * `src/model/runLedger.ts`'s own split.
 */

export interface ServiceErrorLine {
  readonly ts: string;
  readonly requestId: string | null;
  readonly project: string | null;
  readonly place: string | null;
  readonly step: string;
  readonly class: string;
  readonly message: string;
  readonly ms: number;
  readonly sha: string | null;
  readonly node: string | null;
  readonly task: string | null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseLine(raw: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** Parses every `service-error` line of a journal's text. A line that
 * is not JSON, or JSON missing a field its shape needs, is skipped
 * rather than thrown on (mirrors `src/fire/ledger.ts`'s `parseJournal`). */
export function parseServiceErrorLines(text: string): ServiceErrorLine[] {
  const out: ServiceErrorLine[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const obj = parseLine(line);
    if (obj === null) continue;
    if (
      obj.event === "service-error" &&
      isString(obj.ts) &&
      isStringOrNull(obj.project ?? null) &&
      isStringOrNull(obj.place ?? null) &&
      isString(obj.step) &&
      isString(obj.class) &&
      isString(obj.message)
    ) {
      out.push({
        ts: obj.ts,
        requestId: isStringOrNull(obj.requestId) ? obj.requestId : null,
        project: isStringOrNull(obj.project) ? obj.project : null,
        place: isStringOrNull(obj.place) ? obj.place : null,
        step: obj.step,
        class: obj.class,
        message: obj.message,
        ms: typeof obj.ms === "number" ? obj.ms : 0,
        sha: isStringOrNull(obj.sha) ? obj.sha : null,
        node: isStringOrNull(obj.node) ? obj.node : null,
        task: isStringOrNull(obj.task) ? obj.task : null,
      });
    }
  }
  return out;
}

/** `lines`, newest first — the journal's own append order is oldest
 * first, and the errors page (criterion 4) and the landing page's
 * 24-hour count both want newest first. */
export function newestFirst(
  lines: readonly ServiceErrorLine[],
): ServiceErrorLine[] {
  return [...lines].reverse();
}

/** How many of `lines` fall within `windowMs` of `nowMs` (the landing
 * page's own 24-hour count, specification §5): a line whose own `ts`
 * fails to parse is never counted. */
export function countWithinWindow(
  lines: readonly ServiceErrorLine[],
  nowMs: number,
  windowMs: number,
): number {
  const cutoff = nowMs - windowMs;
  let count = 0;
  for (const line of lines) {
    const at = Date.parse(line.ts);
    if (!Number.isNaN(at) && at >= cutoff && at <= nowMs) count += 1;
  }
  return count;
}
