/**
 * One log line per step of a write (node P2-N258, criterion 7): the
 * function logs nothing of its own between START and END (the node's
 * note), so the only record of a request that is killed mid-flight is
 * CloudWatch's own REPORT line — Duration and Status, nothing about
 * what the function was doing. This gives the next such fault a line
 * to read instead: one `write-step` entry per step (`read`, `commit`,
 * and each best-effort step after the commit — the marker, the held
 * state, each post-commit check), naming the step and how many
 * milliseconds it took. Never a secret, never file content: only the
 * step's name, its duration, and identifiers already public in the
 * state file (sha, node, task).
 *
 * Node P2-N266 (the first child of P2-N262) extends this module with
 * the service error's own line, `service-error` (specification §2):
 * the same envelope — the request identifier, the project and the
 * place now added to both kinds of line, read from the ambient
 * request scope (`./requestScope.ts`) rather than threaded through
 * every call site — so one query selects a write's own steps and the
 * errors the request's other catches hit alike.
 */
import { getRequestScope } from "./requestScope.js";

export interface WriteStepFields {
  sha?: string | null;
  node?: string | null;
  task?: string | null;
  /** Set only when the step was abandoned for running out of its own
   * time budget (`checkBudget.ts`) rather than finishing, whichever
   * way it finished. */
  deferred?: boolean;
  /** Set only by the `heartbeat-seed` step (node P2-N293,
   * specification §5): whether the write's own seed found the
   * heartbeat stale and sent one. */
  sent?: boolean;
}

/** The §2 envelope's keys that are never spread from a caller-given
 * object: constructed by name, so an extra key a caller might pass
 * can never reach the line (criterion 2's own test). */
export function logWriteStep(
  step: string,
  ms: number,
  fields: WriteStepFields = {},
): void {
  const scope = getRequestScope();
  console.log(
    JSON.stringify({
      event: "write-step",
      requestId: scope.requestId,
      project: scope.project,
      place: scope.place,
      step,
      ms: Math.round(ms),
      sha: fields.sha,
      node: fields.node,
      task: fields.task,
      deferred: fields.deferred,
      sent: fields.sent,
    }),
  );
}

/** What `logProjectList` carries beyond the envelope every line
 * shares (node P6-N087, specification §8): emitted on a memo miss
 * only, by `src/projectList.ts`'s own resolver, so the ordinary case
 * (a warm instance's 60-second memo) is visible and the cost is
 * bounded at one line a minute per instance. A line of its own, never
 * a field on `write-step`, whose envelope is built key by key against
 * a test of its own. */
export interface ProjectListLogFields {
  anchor: string;
  source: "file" | "environment";
  sha: string | null;
  fallback: string | null;
  ms: number;
}

/** One `project-list` line (node P6-N087, specification §8): the
 * request scope's own envelope plus the resolution just taken. */
export function logProjectList(fields: ProjectListLogFields): void {
  const scope = getRequestScope();
  console.log(
    JSON.stringify({
      event: "project-list",
      requestId: scope.requestId,
      project: scope.project,
      place: scope.place,
      anchor: fields.anchor,
      source: fields.source,
      sha: fields.sha,
      fallback: fields.fallback,
      ms: Math.round(fields.ms),
    }),
  );
}

/** What a service error's own line carries beyond the request scope's
 * own fields: the scope answers `requestId`, `project` and `place` by
 * default, each overridden here only when the caller already knows it
 * better than the ambient scope would — `src/model/store.ts`'s own
 * methods name `project` as `this.reader.owner`/`repo` directly,
 * never trusting a request that might be answering a different one's
 * write. `ms`, present on every line (§2), is 0 for an ordinary catch
 * that timed nothing. */
export interface ServiceErrorFields {
  project?: string | null;
  place?: string | null;
  sha?: string | null;
  node?: string | null;
  task?: string | null;
  ms?: number;
}

function errorClassOf(err: unknown): string {
  return err instanceof Error ? err.constructor.name || "Error" : "Error";
}

/** The error's own message and nothing else, cut at 500 characters
 * (§2): never a request body, a header, file text or `process.env`,
 * none of which a caught error's own message carries. */
function errorMessageOf(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, 500);
}

function serviceErrorEnvelope(
  step: string,
  err: unknown,
  fields: ServiceErrorFields,
): Record<string, unknown> {
  const scope = getRequestScope();
  return {
    event: "service-error",
    requestId: scope.requestId,
    project: fields.project ?? scope.project,
    place: fields.place ?? scope.place,
    step,
    class: errorClassOf(err),
    message: errorMessageOf(err),
    ms: Math.round(fields.ms ?? 0),
    sha: fields.sha,
    node: fields.node,
    task: fields.task,
  };
}

/** One `service-error` line (node P2-N266, criteria 1 and 2): every
 * catch in a production path that today swallows a failure or writes
 * free text to the console calls this instead. Never throws: a
 * logging call is never the reason a caller's own answer changes. */
export function logServiceError(
  step: string,
  err: unknown,
  fields: ServiceErrorFields = {},
): void {
  console.log(JSON.stringify(serviceErrorEnvelope(step, err, fields)));
}

/** The shape every call site already threads through
 * (`StateStore.appendJournalLine`, and the same signature
 * `AfterMergeDispatchDeps.appendJournalLine` gives it): a message for
 * the commit, and the line itself built lazily, since building it is
 * wasted work when the append never runs (`StateStore.appendJournalLine`'s
 * own `buildLine` is why it takes one, not a plain string). */
export type AppendJournalLine = (
  message: string,
  buildLine: () => string,
) => Promise<unknown>;

/** Appends the journal's own `service-error` line for one error
 * `logServiceError` already logged (node P2-N266, criterion 3): the
 * §2 envelope with `ts` added, through the caller's own
 * `appendJournalLine` — never a second `state.json` write, so an
 * error inside the write path can never provoke a second, heavier
 * write of the file whose size this node's plan ties to the fault it
 * answers. Its own failure is logged with `step: "journal-append"`,
 * never raised: the caller's answer is unchanged either way. A no-op
 * with no `appendJournalLine` at all — some catches run with no
 * project resolved yet, or reach no store at all, named with why in
 * the pull request. */
export async function appendServiceErrorJournalLine(
  appendJournalLine: AppendJournalLine | undefined,
  step: string,
  err: unknown,
  fields: ServiceErrorFields = {},
  now: () => Date = () => new Date(),
): Promise<void> {
  if (!appendJournalLine) return;
  try {
    await appendJournalLine(`service error recorded (${step})`, () => {
      const envelope = serviceErrorEnvelope(step, err, fields);
      const ts = now()
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      return JSON.stringify({ ts, ...envelope });
    });
  } catch (journalErr) {
    logServiceError("journal-append", journalErr, fields);
  }
}

/** `logServiceError` and `appendServiceErrorJournalLine` together —
 * the one call most catches in a production path make (node P2-N266,
 * criteria 1 and 3). */
export async function recordServiceError(
  appendJournalLine: AppendJournalLine | undefined,
  step: string,
  err: unknown,
  fields: ServiceErrorFields = {},
  now: () => Date = () => new Date(),
): Promise<void> {
  logServiceError(step, err, fields);
  await appendServiceErrorJournalLine(
    appendJournalLine,
    step,
    err,
    fields,
    now,
  );
}

/** Times `fn`, logging `step` with its elapsed milliseconds once it
 * settles — on a rejection too, so one step's own failure is still
 * timed and still logged before it propagates. */
export async function timedStep<T>(
  step: string,
  fields: WriteStepFields,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await fn();
  } finally {
    logWriteStep(step, Date.now() - startedAt, fields);
  }
}
