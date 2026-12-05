import { describe, expect, it } from "vitest";

import {
  decideTriagerFire,
  detectTriagerEvents,
  FIRE_REPORT_ANSWERED_KIND,
  mayCloseAuthorizedAnswer,
  tasksGoneQuiet,
  tooManyAttemptsNowAnswered,
} from "../src/triager/decide.js";
import {
  ACKNOWLEDGE_ANSWER,
  REPORT_QUESTION_PREFIX,
} from "../src/fire/decide.js";
import { FAILED_PREFIX } from "../src/fire/run.js";
import type { TriagerFiredLine } from "../src/triager/ledger.js";
import { DISABLED_TRIAGER_SETTINGS } from "../src/triager/settings.js";
import type { State } from "../src/model/schema.js";
import { decision, node, task } from "./support/states.js";

const NOW = new Date("2026-12-02T12:00:00Z");

function baseState(partial: Partial<State> = {}): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P1-N001",
        title: "A node with work remaining",
        stage: "specified",
      }),
    ],
    tasks: [],
    decisions: [],
    ...partial,
  };
}

const ENABLED = {
  ...DISABLED_TRIAGER_SETTINGS,
  enabled: true,
  task: { trig: "trig_triager", secret: "agent/triager" },
};

describe("detectTriagerEvents", () => {
  it("names a decision opened for the owner", () => {
    const state = baseState({
      decisions: [decision({ id: "D001", question: "Which way?" })],
    });
    expect(detectTriagerEvents(state, ENABLED)).toContain("decision-opened");
  });

  it("names a second failed verification in a row on one node", () => {
    const state = baseState({
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          step: "verify",
          status: "blocked",
          opened: "2026-12-01T00:00:00Z",
          closed: "2026-12-01T01:00:00Z",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          step: "verify",
          status: "blocked",
          opened: "2026-12-01T02:00:00Z",
          closed: "2026-12-01T03:00:00Z",
        }),
      ],
    });
    expect(detectTriagerEvents(state, ENABLED)).toContain(
      "second-failed-verification",
    );
  });

  it("does not name a second failed verification once one has since closed", () => {
    const state = baseState({
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          step: "verify",
          status: "blocked",
          opened: "2026-12-01T00:00:00Z",
          closed: "2026-12-01T01:00:00Z",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          step: "verify",
          status: "blocked",
          opened: "2026-12-01T02:00:00Z",
          closed: "2026-12-01T03:00:00Z",
        }),
        task({
          id: "T003",
          node: "P1-N001",
          step: "verify",
          status: "closed",
          opened: "2026-12-01T04:00:00Z",
          closed: "2026-12-01T05:00:00Z",
        }),
      ],
    });
    expect(detectTriagerEvents(state, ENABLED)).not.toContain(
      "second-failed-verification",
    );
  });

  it("names a failed check after a merge the service made", () => {
    const state = baseState({
      decisions: [
        decision({
          id: "D001",
          node: "P1-N001",
          question: `${FAILED_PREFIX}: repository x, commit y, pull request z merged, node P1-N001 completed. Failing: ci.`,
        }),
      ],
    });
    const events = detectTriagerEvents(state, ENABLED);
    expect(events).toContain("post-merge-check-failed");
    expect(events).toContain("decision-opened");
  });

  it("names a fire report", () => {
    const state = baseState({
      decisions: [
        decision({
          id: "D001",
          node: "P1-N001",
          question: `${REPORT_QUESTION_PREFIX["too-many-attempts"]}: P1-N001 execute has been fired twice since its last close with no task opened.`,
        }),
      ],
    });
    expect(detectTriagerEvents(state, ENABLED)).toContain("fire-report");
  });

  it("names work stalled when nothing is on offer and no task is open", () => {
    const state = baseState({
      nodes: [
        node({
          id: "P1-N001",
          title: "Waits forever",
          stage: "identified",
          after: ["P1-N999"],
          outcome: null,
        }),
      ],
    });
    expect(detectTriagerEvents(state, ENABLED)).toContain("stalled");
  });

  it("names nothing stalled when every node is done", () => {
    const state = baseState({
      nodes: [node({ id: "P1-N001", title: "Done", stage: "done" })],
    });
    expect(detectTriagerEvents(state, ENABLED)).not.toContain("stalled");
  });

  it("only names events in settings.events", () => {
    const state = baseState({
      decisions: [decision({ id: "D001", question: "Which way?" })],
    });
    const narrowed = { ...ENABLED, events: ["stalled" as const] };
    expect(detectTriagerEvents(state, narrowed)).toEqual([]);
  });

  describe("highlights-stale (P5-N052, criterion 4)", () => {
    function withHighlights(at: string): State {
      return baseState({
        highlights: {
          text: "An account of progress.",
          at,
          session: "session_x",
          sha: "a".repeat(40),
        },
      });
    }

    it("is absent with no context, even past 24 hours", () => {
      const state = withHighlights("2026-12-01T00:00:00Z"); // well over 24h before NOW
      expect(detectTriagerEvents(state, ENABLED)).not.toContain(
        "highlights-stale",
      );
    });

    it("is absent under 24 hours old, even with the plan changed", () => {
      const state = withHighlights("2026-12-02T00:00:00Z"); // 12h before NOW
      expect(
        detectTriagerEvents(state, ENABLED, {
          now: NOW,
          fired: [],
          planChangedSinceHighlights: true,
        }),
      ).not.toContain("highlights-stale");
    });

    it("is absent past 24 hours when the plan has not changed since", () => {
      const state = withHighlights("2026-12-01T00:00:00Z"); // 36h before NOW
      expect(
        detectTriagerEvents(state, ENABLED, {
          now: NOW,
          fired: [],
          planChangedSinceHighlights: false,
        }),
      ).not.toContain("highlights-stale");
    });

    it("names it past 24 hours once the plan has changed since", () => {
      const state = withHighlights("2026-12-01T00:00:00Z"); // 36h before NOW
      expect(
        detectTriagerEvents(state, ENABLED, {
          now: NOW,
          fired: [],
          planChangedSinceHighlights: true,
        }),
      ).toContain("highlights-stale");
    });

    it("is capped at once a day, independent of the batch's own suppression", () => {
      const state = withHighlights("2026-12-01T00:00:00Z"); // 36h before NOW
      const firedToday: TriagerFiredLine[] = [
        {
          ts: "2026-12-02T01:00:00Z", // within the last 24h of NOW
          events: ["highlights-stale"],
          task: "trig_triager",
          session: null,
        },
      ];
      expect(
        detectTriagerEvents(state, ENABLED, {
          now: NOW,
          fired: firedToday,
          planChangedSinceHighlights: true,
        }),
      ).not.toContain("highlights-stale");
    });

    it("picks it back up once a day has passed since the last report of it", () => {
      const state = withHighlights("2026-12-01T00:00:00Z");
      const firedYesterday: TriagerFiredLine[] = [
        {
          ts: "2026-11-30T00:00:00Z", // more than 24h before NOW
          events: ["highlights-stale"],
          task: "trig_triager",
          session: null,
        },
      ];
      expect(
        detectTriagerEvents(state, ENABLED, {
          now: NOW,
          fired: firedYesterday,
          planChangedSinceHighlights: true,
        }),
      ).toContain("highlights-stale");
    });
  });
});

describe("tasksGoneQuiet (P2-N211, criteria 1 and 2)", () => {
  function withOpenTask(partial: Partial<Parameters<typeof task>[0]> = {}) {
    return baseState({
      tasks: [
        task({
          id: "T900",
          node: "P1-N001",
          step: "execute",
          status: "open",
          session: "session_abc",
          opened: "2026-12-02T11:00:00Z",
          closed: null,
          ...partial,
        }),
      ],
    });
  }

  it("names an open task with no write for at least quietMinutes", () => {
    const state = withOpenTask();
    const lastWriteByTask = new Map([["T900", "2026-12-02T11:00:00Z"]]);
    expect(tasksGoneQuiet(state, NOW, lastWriteByTask, new Map(), 45)).toEqual([
      {
        task: "T900",
        node: "P1-N001",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      },
    ]);
  });

  it("does not name a task under quietMinutes since its last write", () => {
    const state = withOpenTask();
    const lastWriteByTask = new Map([["T900", "2026-12-02T11:30:00Z"]]);
    expect(tasksGoneQuiet(state, NOW, lastWriteByTask, new Map(), 45)).toEqual(
      [],
    );
  });

  it("falls back to the task's own opened time with no state-written line yet", () => {
    const state = withOpenTask({ opened: "2026-12-02T11:00:00Z" });
    expect(tasksGoneQuiet(state, NOW, new Map(), new Map(), 45)).toEqual([
      {
        task: "T900",
        node: "P1-N001",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      },
    ]);
  });

  it("ignores a closed task, however old its last write", () => {
    const state = withOpenTask({ status: "closed", closed: NOW.toISOString() });
    const lastWriteByTask = new Map([["T900", "2026-12-02T09:00:00Z"]]);
    expect(tasksGoneQuiet(state, NOW, lastWriteByTask, new Map(), 45)).toEqual(
      [],
    );
  });

  it("does not re-raise within the reraise multiplier of its last raise", () => {
    const state = withOpenTask();
    const lastWriteByTask = new Map([["T900", "2026-12-02T11:00:00Z"]]);
    // Raised 70 minutes ago: under 2 * quietMinutes (90).
    const taskQuietRaised = new Map([["T900", "2026-12-02T10:50:00Z"]]);
    expect(
      tasksGoneQuiet(state, NOW, lastWriteByTask, taskQuietRaised, 45),
    ).toEqual([]);
  });

  it("re-raises once the reraise multiplier of quietMinutes has passed", () => {
    const state = withOpenTask();
    const lastWriteByTask = new Map([["T900", "2026-12-02T11:00:00Z"]]);
    // Raised 91 minutes ago: at least 2 * quietMinutes (90).
    const taskQuietRaised = new Map([["T900", "2026-12-02T10:29:00Z"]]);
    expect(
      tasksGoneQuiet(state, NOW, lastWriteByTask, taskQuietRaised, 45),
    ).toEqual([
      {
        task: "T900",
        node: "P1-N001",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      },
    ]);
  });

  it("re-raises immediately once the task has written again and gone quiet anew", () => {
    const state = withOpenTask();
    // Wrote again at 11:30 (after the earlier raise at 11:05), then quiet
    // for 30 more minutes — still short of quietMinutes, so nothing fires.
    const lastWriteByTask = new Map([["T900", "2026-12-02T11:30:00Z"]]);
    const taskQuietRaised = new Map([["T900", "2026-12-02T11:05:00Z"]]);
    expect(
      tasksGoneQuiet(state, NOW, lastWriteByTask, taskQuietRaised, 45),
    ).toEqual([]);
  });
});

describe("taskQuiet detector (P2-N211)", () => {
  it("is absent with no context", () => {
    const state = baseState({
      tasks: [
        task({
          id: "T900",
          node: "P1-N001",
          status: "open",
          opened: "2026-12-01T00:00:00Z",
          closed: null,
        }),
      ],
    });
    expect(detectTriagerEvents(state, ENABLED)).not.toContain("task-quiet");
  });

  it("names task-quiet once a context with a quiet task is given", () => {
    const state = baseState({
      tasks: [
        task({
          id: "T900",
          node: "P1-N001",
          status: "open",
          opened: "2026-12-02T11:00:00Z",
          closed: null,
        }),
      ],
    });
    const events = detectTriagerEvents(state, ENABLED, {
      now: NOW,
      fired: [],
      quietMinutes: 45,
      lastWriteByTask: new Map(),
    });
    expect(events).toContain("task-quiet");
  });

  it("does not name task-quiet when every open task has written recently", () => {
    const state = baseState({
      tasks: [
        task({
          id: "T900",
          node: "P1-N001",
          status: "open",
          opened: "2026-12-02T11:50:00Z",
          closed: null,
        }),
      ],
    });
    const events = detectTriagerEvents(state, ENABLED, {
      now: NOW,
      fired: [],
      quietMinutes: 45,
      lastWriteByTask: new Map(),
    });
    expect(events).not.toContain("task-quiet");
  });
});

describe("decideTriagerFire", () => {
  function withEvent(): State {
    return baseState({
      decisions: [decision({ id: "D001", question: "Which way?" })],
    });
  }

  it("does not fire when disabled", () => {
    const plan = decideTriagerFire(
      withEvent(),
      DISABLED_TRIAGER_SETTINGS,
      [],
      [],
      NOW,
    );
    expect(plan).toEqual({ fire: false, reason: "disabled" });
  });

  it("does not fire with no scheduled task configured", () => {
    const plan = decideTriagerFire(
      withEvent(),
      { ...ENABLED, task: null },
      [],
      [],
      NOW,
    );
    expect(plan).toEqual({ fire: false, reason: "no-task-configured" });
  });

  it("does not fire with no event true", () => {
    const plan = decideTriagerFire(baseState(), ENABLED, [], [], NOW);
    expect(plan).toEqual({ fire: false, reason: "no-event" });
  });

  it("fires, naming the batch of events true, when nothing suppresses it", () => {
    const plan = decideTriagerFire(withEvent(), ENABLED, [], [], NOW);
    expect(plan).toEqual({ fire: true, events: ["decision-opened"] });
  });

  it("suppresses a second fire inside minIntervalMinutes", () => {
    const fired: TriagerFiredLine[] = [
      {
        ts: "2026-12-02T11:30:00Z",
        events: ["decision-opened"],
        task: "trig_triager",
        session: null,
      },
    ];
    const plan = decideTriagerFire(
      withEvent(),
      { ...ENABLED, minIntervalMinutes: 60 },
      fired,
      [],
      NOW,
    );
    expect(plan).toEqual({ fire: false, reason: "suppressed" });
  });

  it("picks the suppressed event back up once the interval has passed", () => {
    const fired: TriagerFiredLine[] = [
      {
        ts: "2026-12-02T10:30:00Z",
        events: ["decision-opened"],
        task: "trig_triager",
        session: null,
      },
    ];
    const plan = decideTriagerFire(
      withEvent(),
      { ...ENABLED, minIntervalMinutes: 60 },
      fired,
      [],
      NOW,
    );
    expect(plan).toEqual({ fire: true, events: ["decision-opened"] });
  });

  it("does not fire past a 429's retry-after deadline", () => {
    const plan = decideTriagerFire(
      withEvent(),
      ENABLED,
      [],
      [
        {
          ts: "2026-12-02T11:00:00Z",
          task: "trig_triager",
          retryAfter: "2026-12-02T13:00:00Z",
        },
      ],
      NOW,
    );
    expect(plan).toEqual({ fire: false, reason: "retry-after" });
  });

  it("fires on highlights-stale when passed planChangedSinceHighlights, batched with any other event true", () => {
    const state = baseState({
      highlights: {
        text: "An account of progress.",
        at: "2026-12-01T00:00:00Z", // 36h before NOW
        session: "session_x",
        sha: "a".repeat(40),
      },
    });
    const plan = decideTriagerFire(state, ENABLED, [], [], NOW, true);
    expect(plan).toEqual({ fire: true, events: ["highlights-stale"] });
  });

  it("does not fire past the daily cap", () => {
    const fired: TriagerFiredLine[] = Array.from({ length: 2 }, (_, i) => ({
      ts: `2026-12-02T0${i}:00:00Z`,
      events: ["decision-opened" as const],
      task: "trig_triager",
      session: null,
    }));
    const plan = decideTriagerFire(
      withEvent(),
      { ...ENABLED, perDayCap: 2, minIntervalMinutes: 1 },
      fired,
      [],
      NOW,
    );
    expect(plan).toEqual({ fire: false, reason: "day-cap" });
  });
});

describe("tooManyAttemptsNowAnswered / mayCloseAuthorizedAnswer", () => {
  const prefix = REPORT_QUESTION_PREFIX["too-many-attempts"];
  const question = `${prefix}: P1-N001 execute has been fired twice since its last close with no task opened by the sessions those fires started.`;

  it("is false when the question is not a too-many-attempts report", () => {
    expect(tooManyAttemptsNowAnswered("Which way?", [], [], [])).toBe(false);
  });

  it("is false when none of the node/step's fires have since been answered", () => {
    const fired = [
      {
        ts: "2026-12-01T00:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_impl",
        session: null,
      },
      {
        ts: "2026-12-01T01:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_impl",
        session: null,
      },
    ];
    expect(tooManyAttemptsNowAnswered(question, fired, [], [])).toBe(false);
  });

  it("is true once one of the fires is matched to a session that opened a task", () => {
    const fired = [
      {
        ts: "2026-12-01T00:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_impl",
        session: null,
      },
      {
        ts: "2026-12-01T01:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_impl",
        session: null,
      },
    ];
    const firedSession = [
      {
        ts: "2026-12-01T01:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: "trig_impl",
        sessionId: "session_abcdefghijklmnop",
        sessionUrl: "https://claude.ai/code/session_abcdefghijklmnop",
      },
    ];
    const taskOpens = [
      {
        ts: "2026-12-01T01:05:00Z",
        task: "T900",
        node: "P1-N001",
        session: "session_abcdefghijklmnop",
      },
    ];
    expect(
      tooManyAttemptsNowAnswered(question, fired, firedSession, taskOpens),
    ).toBe(true);
    expect(
      mayCloseAuthorizedAnswer(question, [FIRE_REPORT_ANSWERED_KIND], {
        fired,
        firedSession,
        taskOpens,
      }),
    ).toBe(ACKNOWLEDGE_ANSWER);
  });

  it("answers null when the kind is not on mayClose, even if it would verify", () => {
    expect(
      mayCloseAuthorizedAnswer(question, [], {
        fired: [],
        firedSession: [],
        taskOpens: [],
      }),
    ).toBeNull();
  });
});
