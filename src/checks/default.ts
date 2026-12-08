/**
 * Production wiring for the checks queue's two sides (node P2-N276):
 * the send side's queue client, read from `CHECKS_QUEUE_URL` — the
 * same `HeldStateMirrorQueue` the mirror's own `HELD_STATE_QUEUE_URL`
 * names, template.yaml adding the second variable rather than a second
 * queue (the plan's §"What this node does not touch", and why no new
 * resource is proposed) — and a checks run's own dependencies: a
 * `StateStore` and the fire, watch and triager runtimes for one
 * message's project, built the same way `src/watch/tools.ts` and
 * `src/triager/tools.ts` already build one outside a request, since a
 * checks run is not a request either and has no `stateTools.ts`
 * instance of its own to borrow one from.
 */

import {
  getDefaultCommitReader,
  getDefaultGitWriter,
} from "../planRegister/defaultFetcher.js";
import { getDefaultVersionMarker } from "../marker/default.js";
import { getDefaultHeldStateWriter } from "../heldState/default.js";
import { readHeldStateMode } from "../heldState/settings.js";
import { StateStore } from "../model/store.js";
import {
  createPostCommitChecks,
  makeCheckPullRequestWatches,
  type PostCommitChecks,
  type PostCommitChecksDeps,
} from "../model/postCommitChecks.js";
import { defaultFireRuntime } from "../fire/default.js";
import { defaultWatchRuntime } from "../watch/default.js";
import { defaultTriagerRuntime } from "../triager/default.js";
import { SqsChecksQueue, type ChecksQueueSender } from "./queue.js";

function regionFrom(env: NodeJS.ProcessEnv): string {
  return env.AWS_REGION ?? "us-east-1";
}

let cachedQueue: ChecksQueueSender | undefined;
let cachedQueueKey: string | undefined;

/** `undefined` where `CHECKS_QUEUE_URL` is unset or empty (criterion
 * 8): every test, every local run, and any deployment that has not
 * taken this node's one template change yet. */
export function getDefaultChecksQueue(
  env: NodeJS.ProcessEnv = process.env,
): ChecksQueueSender | undefined {
  const queueUrl = env.CHECKS_QUEUE_URL;
  if (!queueUrl) return undefined;
  const key = `${queueUrl}|${regionFrom(env)}`;
  if (cachedQueue && cachedQueueKey === key) return cachedQueue;
  cachedQueue = new SqsChecksQueue(queueUrl, regionFrom(env));
  cachedQueueKey = key;
  return cachedQueue;
}

export function resetDefaultChecksQueueForTests(): void {
  cachedQueue = undefined;
  cachedQueueKey = undefined;
}

/** A checks run's own dependencies for one message's project
 * (`createPostCommitChecks`'s own `deps`, minus `marginMs`, which the
 * run supplies itself): a fresh `StateStore` and fire, watch and
 * triager runtimes built straight from the GitHub App, the same
 * construction `src/watch/tools.ts` and `src/triager/tools.ts` already
 * repeat for the same reason — none of the three has a request's own
 * `stateTools.ts` instance to read one from. `getRemainingTimeMs` is
 * threaded into the store too, so the marker and held-state writes a
 * checks run's own journal commits still make stay bounded by the same
 * budget (P2-N258) rather than risking the one failure mode this node
 * exists to remove, inside the run's own invocation this time. */
export function defaultPostCommitChecksDeps(
  project: { owner: string; repo: string },
  now: () => Date,
  getRemainingTimeMs: () => number,
): Omit<PostCommitChecksDeps, "marginMs"> {
  const store = (): StateStore =>
    new StateStore({
      reader: getDefaultCommitReader(project.owner, project.repo),
      writer: getDefaultGitWriter(project.owner, project.repo),
      now,
      marker: getDefaultVersionMarker(),
      held: getDefaultHeldStateWriter(),
      heldStateMode: readHeldStateMode(),
      getRemainingTimeMs,
    });
  const watchRuntime = () => defaultWatchRuntime(project, now);
  return {
    store,
    now,
    fireRuntime: () => defaultFireRuntime(project, now),
    watchRuntime,
    triagerRuntime: () => defaultTriagerRuntime(project, now),
    checkPullRequestWatches: makeCheckPullRequestWatches(store, watchRuntime),
    getRemainingTimeMs,
  };
}

/** `createPostCommitChecks` over `defaultPostCommitChecksDeps`, for
 * one message's project and the run's own remaining-time budget. */
export function defaultPostCommitChecks(
  project: { owner: string; repo: string },
  now: () => Date,
  getRemainingTimeMs: () => number,
  marginMs: number,
): PostCommitChecks {
  return createPostCommitChecks({
    ...defaultPostCommitChecksDeps(project, now, getRemainingTimeMs),
    marginMs,
  });
}
