import { describe, expect, it } from "vitest";

import type { FireResponse } from "../src/fire/client.js";
import { FireHttpError } from "../src/fire/client.js";
import { parseTriagerJournal } from "../src/triager/ledger.js";
import {
  runTaskQuietCheck,
  runTriagerCheck,
  type TriagerRuntime,
} from "../src/triager/run.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { FakeRepository, NOW, SHA_A, SHA_B } from "./support/view.js";
import { decision, node, stateJson, task } from "./support/states.js";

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

  describe("task-quiet (P2-N211)", () => {
    const QUIET_ONLY = {
      triager: {
        ...ENABLED_SETTINGS.triager,
        events: ["task-quiet"],
        quietMinutes: 45,
      },
    };

    function stateWithQuietTask(): State {
      return {
        ...baseState(),
        decisions: [],
        tasks: [
          task({
            id: "T900",
            node: "P1-N001",
            status: "open",
            session: "session_abc",
            opened: "2026-10-30T11:00:00Z", // 60 minutes before NOW
            closed: null,
          }),
        ],
      };
    }

    it("fires once an open task has gone quiet past quietMinutes, naming its detail", async () => {
      const repo = repoWith(stateWithQuietTask(), QUIET_ONLY);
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

      const { fired, taskQuietRaised } = parseTriagerJournal(journalAt(repo));
      expect(fired[0]).toMatchObject({ events: ["task-quiet"] });
      expect(taskQuietRaised).toHaveLength(1);
      expect(taskQuietRaised[0]).toMatchObject({
        task: "T900",
        node: "P1-N001",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      });
    });

    it("does not fire while the open task has written recently", async () => {
      const state = stateWithQuietTask();
      state.tasks[0] = { ...state.tasks[0]!, opened: "2026-10-30T11:55:00Z" };
      const repo = repoWith(state, QUIET_ONLY);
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
});

describe("runTaskQuietCheck", () => {
  const QUIET_SETTINGS = {
    triager: {
      enabled: true,
      minIntervalMinutes: 60,
      trig: "trig_triager",
      secret: "agent/triager",
      quietMinutes: 45,
    },
  };

  function stateWithQuietTask(): State {
    return {
      ...baseState(),
      decisions: [],
      tasks: [
        task({
          id: "T900",
          node: "P1-N001",
          status: "open",
          session: "session_abc",
          opened: "2026-10-30T11:00:00Z", // 60 minutes before NOW
          closed: null,
        }),
      ],
    };
  }

  it("records a task-quiet-raised line for each open task gone quiet, and answers it", async () => {
    const repo = repoWith(stateWithQuietTask(), QUIET_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const quiet = await runTaskQuietCheck(
      store,
      fakeRuntime(repo, async () => OK_RESPONSE),
    );
    expect(quiet).toEqual([
      {
        task: "T900",
        node: "P1-N001",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      },
    ]);
    const { taskQuietRaised } = parseTriagerJournal(journalAt(repo));
    expect(taskQuietRaised).toHaveLength(1);
  });

  it("never calls fire: it does not start a second triager session", async () => {
    const repo = repoWith(stateWithQuietTask(), QUIET_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    let fireCalls = 0;
    await runTaskQuietCheck(
      store,
      fakeRuntime(repo, async () => {
        fireCalls += 1;
        return OK_RESPONSE;
      }),
    );
    expect(fireCalls).toBe(0);
  });

  it("does not re-raise a task it already raised within the reraise window", async () => {
    const repo = repoWith(stateWithQuietTask(), QUIET_SETTINGS);
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const runtime = fakeRuntime(repo, async () => OK_RESPONSE);
    const first = await runTaskQuietCheck(store, runtime);
    expect(first).toHaveLength(1);
    const second = await runTaskQuietCheck(store, runtime);
    expect(second).toEqual([]);
  });

  it("is a no-op while the triager is off", async () => {
    const repo = repoWith(stateWithQuietTask());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const quiet = await runTaskQuietCheck(
      store,
      fakeRuntime(repo, async () => OK_RESPONSE),
    );
    expect(quiet).toEqual([]);
    expect(repo.commits).toHaveLength(0);
  });
});

describe("the deadline close (P2-N271)", () => {
  function stateWithOldTask(estimateMinutes: number): State {
    return {
      ...baseState(),
      decisions: [],
      nodes: [
        node({
          id: "P1-N001",
          title: "A node with an open decision",
          stage: "specified",
          estimateMinutes,
        }),
      ],
      tasks: [
        task({
          id: "T900",
          node: "P1-N001",
          step: "execute",
          status: "open",
          session: "session_abc",
          opened: "2026-10-30T11:00:00Z", // 60 minutes before NOW
          closed: null,
        }),
      ],
    };
  }

  function stateAt(repo: FakeRepository): State {
    return JSON.parse(
      repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
    ) as State;
  }

  it("closes a task past its deadline even while the triager itself is off (gated on taskLiveness.enabled alone)", async () => {
    // estimateMinutes 5, the defaults (factor 2, floor 20): a
    // 20-minute window, long past at 60 minutes of silence. No
    // `triager` section at all: the close does not wait on it.
    const repo = repoWith(stateWithOldTask(5), {
      taskLiveness: { enabled: true },
    });
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const quiet = await runTaskQuietCheck(
      store,
      fakeRuntime(repo, async () => OK_RESPONSE),
    );
    expect(quiet).toEqual([]);
    const written = stateAt(repo);
    const t = written.tasks.find((x) => x.id === "T900")!;
    expect(t.status).toBe("stale");
    expect(t.staleDeadline).toBeDefined();
  });

  it("leaves the task open when taskLiveness is disabled (today's rule, dormant deadline)", async () => {
    const repo = repoWith(stateWithOldTask(5), {
      taskLiveness: { enabled: false },
    });
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    await runTaskQuietCheck(
      store,
      fakeRuntime(repo, async () => OK_RESPONSE),
    );
    const written = stateAt(repo);
    expect(written.tasks.find((x) => x.id === "T900")!.status).toBe("open");
  });
});
