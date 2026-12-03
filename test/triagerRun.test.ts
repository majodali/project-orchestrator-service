import { describe, expect, it } from "vitest";

import type { FireResponse } from "../src/fire/client.js";
import { FireHttpError } from "../src/fire/client.js";
import { parseTriagerJournal } from "../src/triager/ledger.js";
import { runTriagerCheck, type TriagerRuntime } from "../src/triager/run.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { FakeRepository, NOW, SHA_A, SHA_B } from "./support/view.js";
import { decision, node, stateJson } from "./support/states.js";

const PROJECT = "majodali/project-orchestrator";

function baseState(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: "P1-N001",
        title: "A node with an open decision",
        stage: "specified",
      }),
    ],
    tasks: [],
    decisions: [decision({ id: "D001", question: "Which way?" })],
  };
}

function repoWith(
  state: State,
  orchestratorJson?: Record<string, unknown>,
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  if (orchestratorJson) {
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(orchestratorJson),
    );
  }
  return repo;
}

function fakeRuntime(
  repo: FakeRepository,
  fire: TriagerRuntime["fire"],
  now: () => Date = () => NOW,
): TriagerRuntime {
  return {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire,
    now,
  };
}

const ENABLED_SETTINGS = {
  triager: {
    enabled: true,
    minIntervalMinutes: 60,
    trig: "trig_triager",
    secret: "agent/triager",
  },
};

function journalAt(repo: FakeRepository): string {
  return repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW))!;
}

const OK_RESPONSE: FireResponse = {
  type: "routine_fire",
  claudeCodeSessionId: "session_fired",
  claudeCodeSessionUrl: "https://claude.ai/code/session_fired",
};

describe("runTriagerCheck", () => {
  it("does nothing when the settings file has no triager section", async () => {
    const repo = repoWith(baseState());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let fireCalls = 0;
    await runTriagerCheck(
      store,
      fakeRuntime(repo, async () => {
        fireCalls += 1;
        return OK_RESPONSE;
      }),
      { session: "session_x" },
    );
    expect(fireCalls).toBe(0);
    expect(repo.commits).toHaveLength(0);
  });

  it("does nothing when there is no general event", async () => {
    const repo = repoWith({ ...baseState(), decisions: [] }, ENABLED_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let fireCalls = 0;
    await runTriagerCheck(
      store,
      fakeRuntime(repo, async () => {
        fireCalls += 1;
        return OK_RESPONSE;
      }),
      { session: "session_x" },
    );
    expect(fireCalls).toBe(0);
  });

  it("writes the triager-fired line before calling the endpoint, naming the event batch", async () => {
    const repo = repoWith(baseState(), ENABLED_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const callsAtFireTime: number[] = [];
    let captured: { trigId: string; token: string; text: string } | undefined;
    await runTriagerCheck(
      store,
      fakeRuntime(repo, async (trigId, token, text) => {
        callsAtFireTime.push(repo.commits.length);
        captured = { trigId, token, text };
        return OK_RESPONSE;
      }),
      { session: "session_x" },
    );

    expect(callsAtFireTime).toEqual([1]);
    expect(captured?.trigId).toBe("trig_triager");
    expect(captured?.text).toContain("decision-opened");

    const { fired } = parseTriagerJournal(journalAt(repo));
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      events: ["decision-opened"],
      task: "trig_triager",
      session: "session_x",
    });
  });

  it("suppresses a second fire inside minIntervalMinutes", async () => {
    const repo = repoWith(baseState(), ENABLED_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let fireCalls = 0;
    const fire = async () => {
      fireCalls += 1;
      return OK_RESPONSE;
    };
    await runTriagerCheck(store, fakeRuntime(repo, fire), { session: null });
    expect(fireCalls).toBe(1);
    await runTriagerCheck(store, fakeRuntime(repo, fire), { session: null });
    expect(fireCalls).toBe(1);
  });

  it("records a 429's Retry-After and does not fire again before it passes", async () => {
    const repo = repoWith(baseState(), {
      triager: { ...ENABLED_SETTINGS.triager, minIntervalMinutes: 1 },
    });
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let fireCalls = 0;
    const flakyFire: TriagerRuntime["fire"] = async () => {
      fireCalls += 1;
      throw new FireHttpError("rate limited", 429, 1800, "");
    };
    await runTriagerCheck(store, fakeRuntime(repo, flakyFire), {
      session: null,
    });
    expect(fireCalls).toBe(1);
    const { fire429 } = parseTriagerJournal(journalAt(repo));
    expect(fire429).toHaveLength(1);

    await runTriagerCheck(store, fakeRuntime(repo, flakyFire), {
      session: null,
    });
    expect(fireCalls).toBe(1);
  });

  describe("highlights-stale (P5-N052, criterion 4)", () => {
    const HIGHLIGHTS_ONLY = {
      triager: { ...ENABLED_SETTINGS.triager, events: ["highlights-stale"] },
    };

    function repoWithHighlights(opts: {
      changedSince: boolean;
    }): FakeRepository {
      const oldState = baseState();
      oldState.decisions = [];
      const current: State = {
        ...oldState,
        nodes: opts.changedSince
          ? [
              node({
                id: "P1-N001",
                title: "A node with an open decision",
                stage: "executing",
              }),
            ]
          : oldState.nodes,
        highlights: {
          text: "An account of progress.",
          at: "2026-10-29T00:00:00Z", // 36h before NOW
          session: "session_x",
          sha: SHA_B,
        },
      };
      const repo = new FakeRepository();
      repo.heads.set("main", SHA_A);
      repo.setFile(SHA_A, "orchestration/state.json", stateJson(current));
      repo.setFile(SHA_A, journalPathFor(NOW), "");
      repo.setFile(SHA_B, "orchestration/state.json", stateJson(oldState));
      repo.setFile(
        SHA_A,
        "orchestration/orchestrator.json",
        JSON.stringify(HIGHLIGHTS_ONLY),
      );
      return repo;
    }

    it("fires once the plan has changed since the highlights were written", async () => {
      const repo = repoWithHighlights({ changedSince: true });
      const store = new StateStore({
        reader: repo,
        writer: repo,
        now: () => NOW,
      });
      let fireCalls = 0;
      await runTriagerCheck(
        store,
        fakeRuntime(repo, async () => {
          fireCalls += 1;
          return OK_RESPONSE;
        }),
        { session: "session_x" },
      );
      expect(fireCalls).toBe(1);
      const { fired } = parseTriagerJournal(journalAt(repo));
      expect(fired[0]).toMatchObject({ events: ["highlights-stale"] });
    });

    it("does not fire while the plan is unchanged since the highlights were written", async () => {
      const repo = repoWithHighlights({ changedSince: false });
      const store = new StateStore({
        reader: repo,
        writer: repo,
        now: () => NOW,
      });
      let fireCalls = 0;
      await runTriagerCheck(
        store,
        fakeRuntime(repo, async () => {
          fireCalls += 1;
          return OK_RESPONSE;
        }),
        { session: "session_x" },
      );
      expect(fireCalls).toBe(0);
    });
  });

  it("writes triager-no-session on a call failure that is not a 429", async () => {
    const repo = repoWith(baseState(), ENABLED_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    await runTriagerCheck(
      store,
      fakeRuntime(repo, async () => {
        throw new Error("network blip");
      }),
      { session: null },
    );
    const { noSession } = parseTriagerJournal(journalAt(repo));
    expect(noSession).toHaveLength(1);
    expect(noSession[0]).toMatchObject({ reason: "call-failed" });
  });
});
