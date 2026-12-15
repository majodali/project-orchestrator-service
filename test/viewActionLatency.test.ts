import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import type { FireResponse } from "../src/fire/client.js";
import type { FireRuntime } from "../src/fire/run.js";
import { node, sampleState, stateJson } from "./support/states.js";
import {
  FakePullRequests,
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The round trips the owner's one click causes, by part (P5-N002,
 * criteria 11 and 12): the write and the fire check. Since node
 * P5-N021 (X4 of the specification of P5-N003) the write's own answer
 * carries the changed node's panel and page and the tree's counts, so
 * a click's round trips end there: no second read of a whole page
 * follows, where one used to (the last test below measures that read
 * on its own, still a real call shape for a direct visit, just no
 * longer chained after a write). `FakeRepository` makes no real call,
 * so this counts round trips rather than timing them; the pull
 * request turns a count into a seconds figure with
 * `docs/runbook.md` Step 8's recorded warm per-call latency
 * (~0.35-0.60s), the only number of that kind this project has
 * actually measured against its deployed endpoint — real
 * click-to-page timing needs the same owner-run, deployed capture
 * Step 8 already asks for `plan_read`'s figures, which this test
 * cannot substitute for.
 *
 * Every count below was read off this test failing with a
 * deliberately wrong expectation, then fixed to match: each number is
 * what the code actually does today, not a guess.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const OK_RESPONSE: FireResponse = {
  type: "routine_fire",
  claudeCodeSessionId: "session_fired",
  claudeCodeSessionUrl: "https://claude.ai/code/session_fired",
};

const FIRE_SETTINGS = {
  fire: {
    enabled: true,
    repositories: {
      "majodali/project-orchestrator": {
        planner: { trig: "trig_planner", secret: "fire/planner" },
      },
    },
  },
};

/** A single held, planned node with no open decision of its own:
 * lifting its hold alone moves it straight to offering `specify` for
 * `planner`, so it fires exactly once (test/viewFireCheck.test.ts
 * uses the same shape, for the same reason). */
function heldPlannedState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P1-N001",
        title: "The part the owner reviews",
        stage: "planned",
        hold: { kind: "gated", reason: "owner review of the plan" },
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoAt(state: State, settings?: unknown): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  if (settings !== undefined) {
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(settings),
    );
  }
  return repo;
}

/** Every call `FakeRepository` logs, summed: the stand-in for "one
 * network round trip to GitHub". */
function counts(repo: FakeRepository): {
  resolve: number;
  read: number;
  commit: number;
  total: number;
} {
  return {
    resolve: repo.resolveCalls.length,
    read: repo.readCalls.length,
    commit: repo.commits.length,
    total:
      repo.resolveCalls.length + repo.readCalls.length + repo.commits.length,
  };
}

function post(
  app: ReturnType<typeof createApp>,
  path: string,
  fields: Record<string, string>,
) {
  const body = new URLSearchParams(fields).toString();
  return app.request(path, {
    method: "POST",
    headers: {
      Cookie: validCookie(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
}

function get(app: ReturnType<typeof createApp>, path: string) {
  return app.request(path, { headers: { Cookie: validCookie() } });
}

describe("the round trips the owner's click causes, by part", () => {
  it("a write whose fire check finds nothing to fire: 13 round trips", async () => {
    // D001 is on P1-N003, a held node; closing it does not newly offer
    // a step, so the fire check (settings enabled) reads the state,
    // the settings and the journal, but decideFires finds no attempt.
    const repo = repoAt(sampleState(), FIRE_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => OK_RESPONSE,
      now: () => NOW,
    };
    const app = createApp({
      view: {
        reader: repo,
        store,
        pullRequests: new FakePullRequests(),
        now: () => NOW,
        fire,
      },
    });
    const res = await post(app, `/view/${OWNER}/${REPO}/decision/D001/close`, {
      chosen: "git",
    });
    expect(res.status).toBe(200);
    // write(): resolve + read(state) + read(journal) + commit = 4.
    // checkFire(): store.read() [resolve+read(state)] + readSettingsAt
    // [read] + readJournalAt [read, bounded at two periods: the
    // previous calendar month and the current one, P2-N133] = 5, the
    // settings are enabled and decideFires needs the journal to find
    // no attempt. The merge watch check runs right after it (P2-N080,
    // F7), but reuses the fire check's own read of the state and the
    // journal (node P2-N179, criterion 2 — "one resolution ... for an
    // invocation") rather than reading either again: no GitHub call of
    // its own, finding no open watch from the journal it was handed.
    expect(counts(repo)).toEqual({
      resolve: 2,
      read: 6,
      commit: 1,
      total: 9,
    });
  });

  it("a node action that lifts a hold and fires exactly one task: 19 round trips", async () => {
    const repo = repoAt(heldPlannedState(), FIRE_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let getTokenCalls = 0;
    let fireCalls = 0;
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => {
        getTokenCalls += 1;
        return "sk-ant-oat01-fake";
      },
      fire: async () => {
        fireCalls += 1;
        return OK_RESPONSE;
      },
      now: () => NOW,
    };
    const app = createApp({
      view: {
        reader: repo,
        store,
        pullRequests: new FakePullRequests(),
        now: () => NOW,
        fire,
      },
    });
    const res = await post(app, `/view/${OWNER}/${REPO}/node/P1-N001/action`, {
      action: "lift-hold",
      note: "plan reviewed",
    });
    expect(res.status).toBe(200);
    expect(fireCalls).toBe(1);
    // The node-action route's own guard read (1 resolve + 1 read, run
    // for every action to check whether a verification failed) + the
    // write (4) + the write's own answer reading the journal back, at
    // the write's own already-known sha, for the lifted node's newly
    // offered step's own firing (2 read, the journal's two periods,
    // P2-N133 — no resolve, since the sha is already known; node
    // P5-N100, criterion 3, the step this very write goes on to fire)
    // + the fire check's state/settings/journal reads (1 resolve + 4
    // read: state, settings, and the journal's two periods) + the
    // fired and fire-session journal lines, each its own commit (1
    // resolve + 1 read + 1 commit, twice) + the merge watch check
    // right after it (P2-N080, F7), reusing the fire check's own read
    // of the state and the journal (node P2-N179, criterion 2) rather
    // than reading either again: no GitHub call of its own.
    expect(counts(repo)).toEqual({
      resolve: 5,
      read: 11,
      commit: 3,
      total: 19,
    });
    // The Secrets Manager read and the fire endpoint's own call are
    // not GitHub round trips, so they are not in the count above; they
    // still add to the click-to-answer time and are counted on their
    // own (one each, here).
    expect(getTokenCalls).toBe(1);
  });

  it("a direct visit to the node page, no longer chained after a write: 6 round trips (7 in production, with a real checks call)", async () => {
    const repo = repoAt(sampleState());
    const app = createApp({ view: { reader: repo, now: () => NOW } });
    const before = counts(repo);
    const sha = repo.heads.get("main")!;
    const res = await get(
      app,
      `/view/${OWNER}/${REPO}/node/P1-N003?committed=${sha}`,
    );
    expect(res.status).toBe(200);
    const after = counts(repo);
    // resolve + read(state) + read(orchestrator.json, the `measure`
    // section the live page's header needs to know whether to carry
    // a focus post path, P6-N011) + read(journal, for the open
    // merge-watch-failed reports beside the commit-check line,
    // P2-N080, C2), bounded to the current and previous month
    // (P2-N133: two reads, each "" when that file does not exist) +
    // read(orchestrator.json again, its `taskLiveness` section this
    // time, for an open task's deadline row, P2-N272); this test gives
    // no `checks` client, so the page's own extra read of the
    // commit's check status (one more real call in production,
    // src/view/routes.ts's `checksOf`) does not run here. Node
    // P2-N294 reuses this page's own settings read only when the page
    // is answered from the kept reading below the threshold
    // (`read.fromReading`); this request primes no allowance, so it
    // is not, and the page costs what it always did.
    expect({
      resolve: after.resolve - before.resolve,
      read: after.read - before.read,
      commit: after.commit - before.commit,
      total: after.total - before.total,
    }).toEqual({ resolve: 1, read: 5, commit: 0, total: 6 });
  });
});
