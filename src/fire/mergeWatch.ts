/**
 * The merge watch (P2-N080, C1): pure decision logic over the open
 * watches the journal carries, mirroring `src/fire/decide.ts`'s own
 * split from its I/O (`src/fire/run.ts`'s `runMergeWatchCheck`). A
 * watch's commit is read once per check, oldest merge first, up to the
 * read cap; what each read answers decides, here, which closing line it
 * takes and whether it reports — never whether, or how, to read GitHub,
 * which is `runMergeWatchCheck`'s own job.
 */

import type { MergeWatchCloseLine, MergeWatchLine } from "./ledger.js";

/** Below this, after a merge, only `passing` or `failing` closes a
 * watch — `none` and `running` close nothing. A push-triggered run
 * appears as a check run within seconds, and the fire check following
 * a merge runs seconds after it, so with no grace the merge's own
 * round would close every watch `merge-watch-none` before anything had
 * a chance to start, and nothing would ever be reported. */
export const MERGE_WATCH_GRACE_MINUTES = 2;

/** At or past this many minutes after the merge, a watch still
 * `running` closes `merge-watch-unread` with a report, and one with no
 * check run at all closes `merge-watch-none` silently: the service's
 * own deploy finishes in minutes, so an hour with nothing to show is
 * itself worth the owner's attention, and a commit nothing ever ran a
 * check on is not worth waiting on forever either. */
export const MERGE_WATCH_VERDICT_BOUND_MINUTES = 60;

/** At most this many open watches are read per check, oldest merge
 * first, one GitHub call each: a bound on the check's own cost that
 * does not grow with how many merges stand open. One left unread past
 * the verdict bound closes `merge-watch-unread` with no GitHub call,
 * and one decision names how many closed that way in that check —
 * never one per watch. */
export const MERGE_WATCH_READ_CAP = 10;

/** One open watch, derived from the journal alone. */
export type OpenMergeWatch = MergeWatchLine;

function watchKey(repository: string, sha: string): string {
  return `${repository}@${sha}`;
}

/** The open watches, oldest merge first: a `merge-watch` line whose
 * `(repository, sha)` pair has no closing line (P2-N080, criterion 3 —
 * derived from the journal alone, nothing added to the state file). */
export function openMergeWatches(
  opens: readonly MergeWatchLine[],
  closes: readonly MergeWatchCloseLine[],
): OpenMergeWatch[] {
  const closed = new Set(closes.map((c) => watchKey(c.repository, c.sha)));
  const out: OpenMergeWatch[] = [];
  const seen = new Set<string>();
  for (const line of opens) {
    const key = watchKey(line.repository, line.sha);
    if (closed.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/** A watch's age in minutes at `now`. */
export function ageMinutes(watch: OpenMergeWatch, now: Date): number {
  return (now.getTime() - new Date(watch.ts).getTime()) / 60_000;
}

/** One check run, as far as the merge watch needs it. */
export interface WatchCheckRun {
  readonly name: string;
  readonly detailsUrl: string | null;
}

/** What reading a watch's commit answered: its raw state, and (when
 * `failing`) which runs failed, each with its `details_url` (criterion
 * 9). `unreadable` is a failed GitHub read — closes nothing and reports
 * nothing (criterion 16). */
export type WatchReadResult =
  | { readonly state: "passing" }
  | { readonly state: "failing"; readonly failing: readonly WatchCheckRun[] }
  | { readonly state: "running" }
  | { readonly state: "none" }
  | { readonly state: "unreadable" };

/** What `decideWatches` answers for one watch the read cap admitted:
 * `close` is null while the watch stays open. */
export interface WatchDecision {
  readonly watch: OpenMergeWatch;
  readonly close:
    | { readonly event: "merge-watch-passed" }
    | {
        readonly event: "merge-watch-failed";
        readonly failing: readonly WatchCheckRun[];
      }
    | { readonly event: "merge-watch-none" }
    | { readonly event: "merge-watch-unread"; readonly reason: "running" }
    | null;
}

/**
 * For each of `watches` (already read, oldest merge first, at most
 * `MERGE_WATCH_READ_CAP` of them — `runMergeWatchCheck`'s job, not
 * this function's), which closing line it takes and whether it
 * reports. Pure: every read is already in `reads`, keyed by
 * `(repository, sha)` the same way `openMergeWatches` keys it.
 */
export function decideWatches(
  watches: readonly OpenMergeWatch[],
  now: Date,
  reads: ReadonlyMap<string, WatchReadResult>,
): WatchDecision[] {
  return watches.map((watch) => {
    const read = reads.get(watchKey(watch.repository, watch.sha));
    if (read === undefined || read.state === "unreadable") {
      return { watch, close: null };
    }
    if (read.state === "passing") {
      return { watch, close: { event: "merge-watch-passed" } };
    }
    if (read.state === "failing") {
      return {
        watch,
        close: { event: "merge-watch-failed", failing: read.failing },
      };
    }
    // "none" or "running": the grace keeps the merge's own round from
    // closing it on a check run GitHub has not registered yet
    // (criterion 12); neither closes before the verdict bound either
    // (criterion 13 fixes what happens once it is reached).
    const age = ageMinutes(watch, now);
    if (age < MERGE_WATCH_GRACE_MINUTES) return { watch, close: null };
    if (age < MERGE_WATCH_VERDICT_BOUND_MINUTES) {
      return { watch, close: null };
    }
    return read.state === "running"
      ? { watch, close: { event: "merge-watch-unread", reason: "running" } }
      : { watch, close: { event: "merge-watch-none" } };
  });
}
