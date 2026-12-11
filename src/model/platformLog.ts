/**
 * The allowlist of shapes and the masking table the specification of
 * P2-N262 fixes in its §9, for anything read back from the function's
 * own CloudWatch log group: only the service's own JSON envelope
 * (`write-step` / `service-error`, `./writeLog.ts`) and the
 * platform's own `START`, `END`, `REPORT` and `Task timed out` lines
 * ever reach an answer or a page; everything else is withheld, never
 * shown verbatim, so a stray `console.log` of a secret cannot reach a
 * reader through this path. Pure parsing only, no AWS SDK import, so
 * this stays reachable from `src/view/` (test/viewSource.test.ts,
 * V6/V17): node P2-N267's own read of the platform's lines
 * (`./killedRequests.ts`) and node P2-N268's read-only tool both parse
 * through this one module, so the allowlist and the masking table are
 * fixed once.
 */

/** A platform line's own fields, as far as the line at hand carries
 * them — `REPORT` carries every one; `START` and `END` carry only
 * `requestId`; the runtime's own kill message carries `requestId` and
 * nothing numeric a `REPORT` line would (its own "after N seconds" is
 * never kept, since the `REPORT` line that follows every request,
 * killed or not, already carries the same span as `durationMs`). */
export interface PlatformLineFields {
  readonly kind: "start" | "end" | "report" | "task-timed-out";
  readonly requestId: string | null;
  readonly durationMs: number | null;
  readonly billedDurationMs: number | null;
  readonly memorySizeMb: number | null;
  readonly maxMemoryUsedMb: number | null;
  readonly status: string | null;
}

const START_RE = /^START RequestId:\s*(\S+)\s+Version:/;
const END_RE = /^END RequestId:\s*(\S+)/;
const REPORT_RE =
  /^REPORT RequestId:\s*(\S+)\s+Duration:\s*([\d.]+)\s*ms\s+Billed Duration:\s*([\d.]+)\s*ms\s+Memory Size:\s*(\d+)\s*MB\s+Max Memory Used:\s*(\d+)\s*MB(?:\s+Init Duration:\s*[\d.]+\s*ms)?(?:\s+Status:\s*(\S+))?/;
const TASK_TIMED_OUT_RE = /^\S+\s+(\S+)\s+Task timed out after [\d.]+ seconds/;

function empty(
  kind: PlatformLineFields["kind"],
  requestId: string | null,
): PlatformLineFields {
  return {
    kind,
    requestId,
    durationMs: null,
    billedDurationMs: null,
    memorySizeMb: null,
    maxMemoryUsedMb: null,
    status: null,
  };
}

/** Parses one raw log line as a platform line (specification §9's
 * second allowlisted shape), or answers `null` when it is neither
 * `START`, `END`, `REPORT` nor the runtime's own timeout message —
 * the caller's own signal to withhold it. */
export function parsePlatformLine(message: string): PlatformLineFields | null {
  let m = REPORT_RE.exec(message);
  if (m) {
    return {
      kind: "report",
      requestId: m[1]!,
      durationMs: Number(m[2]),
      billedDurationMs: Number(m[3]),
      memorySizeMb: Number(m[4]),
      maxMemoryUsedMb: Number(m[5]),
      status: m[6] ?? null,
    };
  }
  m = TASK_TIMED_OUT_RE.exec(message);
  if (m) return empty("task-timed-out", m[1]!);
  m = START_RE.exec(message);
  if (m) return empty("start", m[1]!);
  m = END_RE.exec(message);
  if (m) return empty("end", m[1]!);
  return null;
}

/** What a line that is neither the service's own envelope nor a
 * recognised platform line is answered as (specification §9): never
 * shown verbatim. */
export const WITHHELD_UNRECOGNISED_SHAPE = "withheld (unrecognised shape)";

const ACCOUNT_NUMBER_RE = /\b\d{12}\b/g;
const GITHUB_TOKEN_RE =
  /gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}/g;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const AUTHORIZATION_VALUE_RE = /\b(authorization|bearer)\b\s*[:=]?\s*\S+/gi;

/** The masking table (specification §9), applied to every value that
 * survives the allowlist: an account number (in an ARN or a log
 * stream name too), a GitHub token, a JWT, and an authorization
 * header's value, each replaced and never left to reach a reader. */
export function maskSecrets(value: string): string {
  return value
    .replace(ACCOUNT_NUMBER_RE, "<account>")
    .replace(GITHUB_TOKEN_RE, "<token>")
    .replace(JWT_RE, "<token>")
    .replace(
      AUTHORIZATION_VALUE_RE,
      (_match, word: string) => `${word} <token>`,
    );
}
