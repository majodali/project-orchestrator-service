import { describe, expect, it } from "vitest";

import { MAX_FIRES_PER_WRITE, decideFires } from "../src/fire/decide.js";
import type {
  DecisionCloseLine,
  Fire429Line,
  FireNoSessionLine,
  FiredLine,
  FiredSessionLine,
  TaskOpenLine,
} from "../src/fire/ledger.js";
import {
  DISABLED_FIRE_SETTINGS,
  type FireSettings,
} from "../src/fire/settings.js";
import type { State } from "../src/model/schema.js";
import { decision, node, task } from "./support/states.js";

const NOW = new Date("2026-11-24T12:00:00Z");
const REPO = "majodali/project-orchestrator-service";
const REF = { trig: "trig_impl", secret: "fire/impl" };

function settingsWith(overrides: Partial<FireSettings> = {}): FireSettings {
  return {
    ...DISABLED_FIRE_SETTINGS,
    enabled: true,
    checkAfterMinutes: 45,
    repositories: new Map([[REPO, { implementer: REF }]]),
    ...overrides,
  };
}

/** One node offering `execute` (role implementer), in `REPO`, with no
 * open task and no close yet. */
function specifiedState(): State {
  return {
    schema: 0,
    project: REPO,
    nodes: [
      node({
        id: "P1-N001",
        title: "A node that offers execute",
        stage: "specified",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

describe("decideFires", () => {
  it("fires nothing when the settings are disabled", () => {
    const plan = decideFires(
      specifiedState(),
      DISABLED_FIRE_SETTINGS,
      [],
      [],
      NOW,
    );
    expect(plan.attempts).toEqual([]);
    expect(plan.reports).toEqual([]);
  });

  it("fires the one candidate when nothing has fired for it before", () => {
    const plan = decideFires(specifiedState(), settingsWith(), [], [], NOW);
    expect(plan.attempts).toHaveLength(1);
    expect(plan.attempts[0]).toMatchObject({
      node: { id: "P1-N001" },
      step: "execute",
      role: "implementer",
      repository: REPO,
      ref: REF,
    });
    expect(plan.reports).toEqual([]);
  });

  it("reports, rather than fires, a role and repository with no configured task", () => {
    const plan = decideFires(
      specifiedState(),
      settingsWith({ repositories: new Map() }),
      [],
      [],
      NOW,
    );
    expect(plan.attempts).toEqual([]);
    expect(plan.reports).toHaveLength(1);
    expect(plan.reports[0]).toMatchObject({
      node: { id: "P1-N001" },
      reason: "no-task-configured",
    });
  });

  it("fires a planner under the coordinating repository for a plan step on a node carrying the service repository (P2-N111)", () => {
    const COORDINATING = "majodali/project-orchestrator";
    const PLANNER_REF = { trig: "trig_plan", secret: "fire/plan" };
    const state: State = {
      schema: 0,
      project: COORDINATING,
      nodes: [
        node({
          id: "P2-N200",
          title: "A node planned from the service repository",
          stage: "identified",
          repository: REPO,
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const settings = settingsWith({
      // No planner configured for REPO: before P2-N111, the step
      // resolved to the node's own repository and this reported
      // no-task-configured instead of firing.
      repositories: new Map([[COORDINATING, { planner: PLANNER_REF }]]),
    });
    const plan = decideFires(state, settings, [], [], NOW);
    expect(plan.reports).toEqual([]);
    expect(plan.attempts).toHaveLength(1);
    expect(plan.attempts[0]).toMatchObject({
      node: { id: "P2-N200" },
      step: "plan",
      role: "planner",
      repository: COORDINATING,
      ref: PLANNER_REF,
    });
  });

  it("does not fire again within checkAfterMinutes of the last fire for the same node and step", () => {
    const fired: FiredLine[] = [
      {
        ts: "2026-11-24T11:30:00Z", // 30 minutes ago; checkAfterMinutes is 45
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
    ];
    const plan = decideFires(specifiedState(), settingsWith(), fired, [], NOW);
    expect(plan.attempts).toEqual([]);
    expect(plan.reports).toEqual([]);
  });

  it("fires again once checkAfterMinutes has passed since the one earlier fire", () => {
    const fired: FiredLine[] = [
      {
        ts: "2026-11-24T11:00:00Z", // 60 minutes ago
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
    ];
    const plan = decideFires(specifiedState(), settingsWith(), fired, [], NOW);
    expect(plan.attempts).toHaveLength(1);
  });

  it("reports, rather than fires a third time, once two fires stand since the node's last close", () => {
    const fired: FiredLine[] = [
      {
        ts: "2026-11-24T09:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
      {
        ts: "2026-11-24T10:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
    ];
    const plan = decideFires(specifiedState(), settingsWith(), fired, [], NOW);
    expect(plan.attempts).toEqual([]);
    expect(plan.reports).toHaveLength(1);
    expect(plan.reports[0]?.reason).toBe("too-many-attempts");
  });

  it("only counts fires since the node's last close", () => {
    const state = specifiedState();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N001",
        status: "closed",
        closed: "2026-11-24T10:30:00Z",
      }),
    );
    const fired: FiredLine[] = [
      // Both before the last close: stale attempts from an earlier round.
      {
        ts: "2026-11-24T09:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
      {
        ts: "2026-11-24T09:30:00Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
    ];
    const plan = decideFires(state, settingsWith(), fired, [], NOW);
    expect(plan.attempts).toHaveLength(1);
    expect(plan.reports).toEqual([]);
  });

  it("stops firing a task that has reached its per-task hourly cap", () => {
    const fired: FiredLine[] = Array.from({ length: 2 }, (_, i) => ({
      ts: `2026-11-24T11:${String(i).padStart(2, "0")}:00Z`,
      node: `P1-N00${i + 2}`,
      step: "execute",
      task: REF.trig,
      session: null,
    }));
    const plan = decideFires(
      specifiedState(),
      settingsWith({ perTaskHourlyCap: 2 }),
      fired,
      [],
      NOW,
    );
    expect(plan.attempts).toEqual([]);
  });

  it("stops firing once the per-account hourly cap is reached", () => {
    const fired: FiredLine[] = [
      {
        ts: "2026-11-24T11:50:00Z",
        node: "P9-N999",
        step: "plan",
        task: "trig_other",
        session: null,
      },
    ];
    const plan = decideFires(
      specifiedState(),
      settingsWith({ perAccountHourlyCap: 1 }),
      fired,
      [],
      NOW,
    );
    expect(plan.attempts).toEqual([]);
  });

  it("stops firing once the per-account daily cap is reached, even with the hourly caps unspent (design 4)", () => {
    // More than an hour ago, so the hourly caps are clear, but within
    // the last 24 hours, so the daily cap still counts it.
    const fired: FiredLine[] = [
      {
        ts: "2026-11-23T13:00:00Z",
        node: "P9-N999",
        step: "plan",
        task: "trig_other",
        session: null,
      },
    ];
    const plan = decideFires(
      specifiedState(),
      settingsWith({ perAccountDailyCap: 1 }),
      fired,
      [],
      NOW,
    );
    expect(plan.attempts).toEqual([]);
  });

  it("does not count a fire older than 24 hours against the daily cap", () => {
    const fired: FiredLine[] = [
      {
        ts: "2026-11-23T11:00:00Z", // just over 24 hours before NOW
        node: "P9-N999",
        step: "plan",
        task: "trig_other",
        session: null,
      },
    ];
    const plan = decideFires(
      specifiedState(),
      settingsWith({ perAccountDailyCap: 1 }),
      fired,
      [],
      NOW,
    );
    expect(plan.attempts).toHaveLength(1);
  });

  it("does not fire a task a 429 still blocks", () => {
    const fire429: Fire429Line[] = [
      {
        ts: "2026-11-24T11:00:00Z",
        task: REF.trig,
        retryAfter: "2026-11-24T12:30:00Z",
      },
    ];
    const plan = decideFires(
      specifiedState(),
      settingsWith(),
      [],
      fire429,
      NOW,
    );
    expect(plan.attempts).toEqual([]);
  });

  it("fires again once a 429's Retry-After has passed", () => {
    const fire429: Fire429Line[] = [
      {
        ts: "2026-11-24T11:00:00Z",
        task: REF.trig,
        retryAfter: "2026-11-24T11:30:00Z",
      },
    ];
    const plan = decideFires(
      specifiedState(),
      settingsWith(),
      [],
      fire429,
      NOW,
    );
    expect(plan.attempts).toHaveLength(1);
  });

  describe("recovery after an acknowledged report (P2-N082)", () => {
    // A separate clock from the file's own NOW (2026-11-24): these
    // fixtures replay P2-N033's own dates, 2026-11-27.
    const RECOVERY_NOW = new Date("2026-11-27T11:22:35Z");

    const REPORT_QUESTION =
      "Fire: too many bare attempts: P1-N001 execute has been fired twice since its last close with no task opened.";

    function stateWithClosedReport(chosen: string): State {
      const state = specifiedState();
      state.decisions.push(
        decision({
          id: "D173",
          node: "P1-N001",
          question: REPORT_QUESTION,
          chosen,
          decided: "2026-11-27",
        }),
      );
      return state;
    }

    const OLD_FIRES: FiredLine[] = [
      {
        ts: "2026-11-27T09:05:41Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
      {
        ts: "2026-11-27T11:06:20Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
    ];

    const REPORT_CLOSED: DecisionCloseLine = {
      ts: "2026-11-27T11:22:31Z",
      node: "P1-N001",
      decisionId: "D173",
      chosen: "acknowledge",
    };

    it("fires once, and opens no report, on the write that closes the report (criterion 2)", () => {
      const plan = decideFires(
        stateWithClosedReport("acknowledge"),
        settingsWith(),
        OLD_FIRES,
        [],
        RECOVERY_NOW,
        [REPORT_CLOSED],
        REPORT_CLOSED,
      );
      expect(plan.attempts).toHaveLength(1);
      expect(plan.reports).toEqual([]);
    });

    it("only counts fires since the report's closing, not since the node's last close", () => {
      // Two bare fires stood before the close; none since. Counting
      // them again would report right back rather than recovering.
      const plan = decideFires(
        stateWithClosedReport("acknowledge"),
        settingsWith(),
        OLD_FIRES,
        [],
        RECOVERY_NOW,
        [REPORT_CLOSED],
        null, // a later write, not the one that closed the report
      );
      expect(plan.attempts).toHaveLength(1);
      expect(plan.reports).toEqual([]);
    });

    it("reports again once two further bare fires stand since the restart (criterion 3)", () => {
      const fired: FiredLine[] = [
        ...OLD_FIRES,
        {
          ts: "2026-11-27T11:30:00Z", // after the report's closing
          node: "P1-N001",
          step: "execute",
          task: REF.trig,
          session: null,
        },
        {
          ts: "2026-11-27T12:15:00Z",
          node: "P1-N001",
          step: "execute",
          task: REF.trig,
          session: null,
        },
      ];
      const plan = decideFires(
        stateWithClosedReport("acknowledge"),
        settingsWith(),
        fired,
        [],
        new Date("2026-11-27T13:00:00Z"),
        [REPORT_CLOSED],
        null,
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]?.reason).toBe("too-many-attempts");
    });

    it('restarts the count the same way for "fire it by hand with Run now"', () => {
      const runNowClosed: DecisionCloseLine = {
        ...REPORT_CLOSED,
        chosen: "fire it by hand with Run now",
      };
      const plan = decideFires(
        stateWithClosedReport("fire it by hand with Run now"),
        settingsWith(),
        OLD_FIRES,
        [],
        RECOVERY_NOW,
        [runNowClosed],
        null, // a later write, not the one that closed the report
      );
      expect(plan.attempts).toHaveLength(1);
      expect(plan.reports).toEqual([]);
    });

    it('does not fire on the write that closes the report with "fire it by hand with Run now" (criterion 4)', () => {
      const runNowClosed: DecisionCloseLine = {
        ...REPORT_CLOSED,
        chosen: "fire it by hand with Run now",
      };
      const plan = decideFires(
        stateWithClosedReport("fire it by hand with Run now"),
        settingsWith(),
        OLD_FIRES,
        [],
        RECOVERY_NOW,
        [runNowClosed],
        runNowClosed, // this round's own trigger was that very write
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toEqual([]);
    });

    it("fires normally on the next write after a Run-now hand-off", () => {
      const runNowClosed: DecisionCloseLine = {
        ...REPORT_CLOSED,
        chosen: "fire it by hand with Run now",
      };
      const plan = decideFires(
        stateWithClosedReport("fire it by hand with Run now"),
        settingsWith(),
        OLD_FIRES,
        [],
        RECOVERY_NOW,
        [runNowClosed],
        null, // the suppression only ever applies to its own write
      );
      expect(plan.attempts).toHaveLength(1);
    });

    it("does not restart the count when the journal cannot give the closing's time, and stays gated rather than guess", () => {
      // The decision is closed in the state, but its journal line
      // cannot be found (should not happen: defensive only). The count
      // then stays exactly as it stood before the close: the two old
      // fires are still counted, and reported again rather than fired
      // on a guessed boundary. A later `now` than `RECOVERY_NOW`, well
      // past checkAfterMinutes since the second of OLD_FIRES, keeps this
      // test about the guessed-boundary path rather than P2-N161's own
      // waiting rule (exercised on its own below).
      const plan = decideFires(
        stateWithClosedReport("acknowledge"),
        settingsWith(),
        OLD_FIRES,
        [],
        new Date("2026-11-27T12:00:00Z"),
        [], // no decision_close line at all for D173
        null,
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]?.reason).toBe("too-many-attempts");
    });
  });

  describe("the bare-attempt count reconciled against the sessions (P2-N122)", () => {
    const FIRED: FiredLine[] = [
      {
        ts: "2026-11-24T09:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
      {
        ts: "2026-11-24T10:00:00Z",
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      },
    ];

    function firedSessionFor(fired: FiredLine): FiredSessionLine {
      return {
        ts: fired.ts,
        node: fired.node,
        step: fired.step,
        task: fired.task,
        sessionId: "cse_015Vm2MtBkbHdt6MRTLXRD9J",
        sessionUrl: "https://claude.ai/code/session_015Vm2MtBkbHdt6MRTLXRD9J",
      };
    }

    it("does not count a fire whose session went on to claim a task, anywhere, against the two-fire report (criterion 9)", () => {
      const firedSession = [firedSessionFor(FIRED[0]!)];
      const taskOpens: TaskOpenLine[] = [
        {
          ts: "2026-11-24T09:05:00Z",
          task: "T500",
          node: "P1-N099", // another node entirely: still counts (design 3)
          session: "session_015Vm2MtBkbHdt6MRTLXRD9J",
        },
      ];
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        FIRED,
        [],
        NOW,
        [],
        null,
        firedSession,
        taskOpens,
      );
      // One of the two fires is answered, so only one is bare: no
      // report, and the delay (F4) reads the latest fire regardless —
      // two hours old, past checkAfterMinutes, so it fires again.
      expect(plan.attempts).toHaveLength(1);
      expect(plan.reports).toEqual([]);
    });

    it("still counts a fire with no fired-session line, and one whose session claimed nothing", () => {
      const firedSession: FiredSessionLine[] = []; // neither fire got one
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        FIRED,
        [],
        NOW,
        [],
        null,
        firedSession,
        [],
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]?.reason).toBe("too-many-attempts");
      expect(plan.reports[0]?.detail).toBe(
        "P1-N001 execute has been fired twice since its last close with no task opened by the sessions those fires started",
      );
    });

    it("reports when both fires' sessions claimed nothing, having had a fired-session line each", () => {
      const firedSession = FIRED.map(firedSessionFor);
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        FIRED,
        [],
        NOW,
        [],
        null,
        firedSession,
        [], // no task_open anywhere
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]?.reason).toBe("too-many-attempts");
    });

    it("neither reports nor re-fires within checkAfterMinutes when one fire of the pair is answered and the other is bare (F4)", () => {
      const fired: FiredLine[] = [
        {
          ts: "2026-11-24T11:30:00Z", // 30 minutes before NOW; checkAfterMinutes is 45
          node: "P1-N001",
          step: "execute",
          task: REF.trig,
          session: null,
        },
        {
          ts: "2026-11-24T09:00:00Z", // long answered, well outside the delay
          node: "P1-N001",
          step: "execute",
          task: REF.trig,
          session: null,
        },
      ];
      const firedSession = [firedSessionFor(fired[1]!)];
      const taskOpens: TaskOpenLine[] = [
        {
          ts: "2026-11-24T09:05:00Z",
          task: "T500",
          node: "P1-N001",
          session: "session_015Vm2MtBkbHdt6MRTLXRD9J",
        },
      ];
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        fired,
        [],
        NOW,
        [],
        null,
        firedSession,
        taskOpens,
      );
      // Not reported (only one bare fire), and not re-fired either:
      // the latest fire of the pair is 30 minutes old, under the
      // 45-minute delay, answered or not.
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toEqual([]);
    });
  });

  describe("a report waits for the latest fire's session (P2-N161)", () => {
    const OLD_BARE: FiredLine = {
      ts: "2026-11-24T09:00:00Z", // 3 hours ago: well past checkAfterMinutes
      node: "P1-N001",
      step: "execute",
      task: REF.trig,
      session: null,
    };

    it("raises no report and fires no third time when the second fire is younger than checkAfterMinutes (criterion 1)", () => {
      const recent: FiredLine = {
        ts: "2026-11-24T11:50:00Z", // 10 minutes ago; checkAfterMinutes is 45
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      };
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        [OLD_BARE, recent],
        [],
        NOW,
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toEqual([]);
    });

    it("reports the same pair once checkAfterMinutes has passed since the second fire too (criterion 1)", () => {
      const nowAged: FiredLine = {
        ts: "2026-11-24T11:14:00Z", // 46 minutes ago: just past checkAfterMinutes
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      };
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        [OLD_BARE, nowAged],
        [],
        NOW,
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]?.reason).toBe("too-many-attempts");
    });

    it("leaves no report when the latest fire's session opens a task inside the waiting time (criterion 1)", () => {
      const recent: FiredLine = {
        ts: "2026-11-24T11:50:00Z", // 10 minutes ago
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      };
      const firedSession: FiredSessionLine[] = [
        {
          ts: recent.ts,
          node: recent.node,
          step: recent.step,
          task: recent.task,
          sessionId: "cse_015Vm2MtBkbHdt6MRTLXRD9J",
          sessionUrl: "https://claude.ai/code/session_015Vm2MtBkbHdt6MRTLXRD9J",
        },
      ];
      const taskOpens: TaskOpenLine[] = [
        {
          ts: "2026-11-24T11:51:00Z",
          task: "T500",
          node: "P1-N001",
          session: "session_015Vm2MtBkbHdt6MRTLXRD9J",
        },
      ];
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        [OLD_BARE, recent],
        [],
        NOW,
        [],
        null,
        firedSession,
        taskOpens,
      );
      expect(plan.reports).toEqual([]);
    });

    it("counts a fire-no-session fire at once, without waiting checkAfterMinutes (criterion 3)", () => {
      const justFailed: FiredLine = {
        ts: "2026-11-24T11:59:00Z", // 1 minute ago: nowhere near checkAfterMinutes
        node: "P1-N001",
        step: "execute",
        task: REF.trig,
        session: null,
      };
      const fireNoSession: FireNoSessionLine[] = [
        {
          ts: justFailed.ts,
          node: justFailed.node,
          step: justFailed.step,
          task: justFailed.task,
          reason: "call-failed",
          status: 500,
          detail: "server error",
        },
      ];
      const plan = decideFires(
        specifiedState(),
        settingsWith(),
        [OLD_BARE, justFailed],
        [],
        NOW,
        [],
        null,
        [],
        [],
        fireNoSession,
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]?.reason).toBe("too-many-attempts");
    });
  });

  it("never plans more than two attempts from one write", () => {
    const state: State = {
      schema: 0,
      project: REPO,
      nodes: [
        node({ id: "P1-N001", title: "First offer", stage: "specified" }),
        node({ id: "P1-N002", title: "Second offer", stage: "specified" }),
        node({ id: "P1-N003", title: "Third offer", stage: "specified" }),
      ],
      tasks: [],
      decisions: [],
    };
    const plan = decideFires(state, settingsWith(), [], [], NOW);
    expect(plan.attempts).toHaveLength(MAX_FIRES_PER_WRITE);
    expect(plan.attempts.map((a) => a.node.id)).toEqual(["P1-N001", "P1-N002"]);
  });

  describe("a higher review's check node (P6-N009, child A2, criterion 10)", () => {
    /** A parent with two work children, verifying with a check node
     * that offers `verify` — a higher review, since its parent has
     * work children. */
    function higherReviewState(): State {
      return {
        schema: 0,
        project: REPO,
        nodes: [
          node({
            id: "P1-N001",
            title: "The broken-down parent",
            stage: "verifying",
          }),
          node({
            id: "P1-N002",
            title: "Work child one",
            stage: "done",
            parent: "P1-N001",
            done: "2026-11-01",
          }),
          node({
            id: "P1-N003",
            title: "Work child two",
            stage: "done",
            parent: "P1-N001",
            done: "2026-11-02",
          }),
          node({
            id: "P1-N004",
            title: "Verification of The broken-down parent",
            stage: "specified",
            parent: "P1-N001",
            kind: "check",
          }),
        ],
        tasks: [],
        decisions: [],
      };
    }

    const HIGHER_REF = { trig: "trig_higher", secret: "fire/higher" };
    const REVIEWER_REF = { trig: "trig_reviewer", secret: "fire/reviewer" };

    it("fires through reviewer-higher when one is configured, naming it as the role used", () => {
      const plan = decideFires(
        higherReviewState(),
        settingsWith({
          repositories: new Map([
            [REPO, { reviewer: REVIEWER_REF, "reviewer-higher": HIGHER_REF }],
          ]),
        }),
        [],
        [],
        NOW,
      );
      expect(plan.attempts).toHaveLength(1);
      expect(plan.attempts[0]).toMatchObject({
        node: { id: "P1-N004" },
        step: "verify",
        role: "reviewer-higher",
        repository: REPO,
        ref: HIGHER_REF,
      });
      expect(plan.reports).toEqual([]);
    });

    it("falls back to reviewer when reviewer-higher is not configured, naming reviewer as the role used", () => {
      const plan = decideFires(
        higherReviewState(),
        settingsWith({
          repositories: new Map([[REPO, { reviewer: REVIEWER_REF }]]),
        }),
        [],
        [],
        NOW,
      );
      expect(plan.attempts).toHaveLength(1);
      expect(plan.attempts[0]).toMatchObject({
        node: { id: "P1-N004" },
        step: "verify",
        role: "reviewer",
        repository: REPO,
        ref: REVIEWER_REF,
      });
      expect(plan.reports).toEqual([]);
    });

    it("reports no scheduled task for reviewer when neither it nor reviewer-higher is configured", () => {
      const plan = decideFires(
        higherReviewState(),
        settingsWith({ repositories: new Map() }),
        [],
        [],
        NOW,
      );
      expect(plan.attempts).toEqual([]);
      expect(plan.reports).toHaveLength(1);
      expect(plan.reports[0]).toMatchObject({
        node: { id: "P1-N004" },
        reason: "no-task-configured",
        detail: `no scheduled task is configured for reviewer in ${REPO}`,
      });
    });

    it("fires an ordinary verify (a leaf node's own, no work children) through reviewer, never reviewer-higher", () => {
      const state: State = {
        schema: 0,
        project: REPO,
        nodes: [
          node({ id: "P2-N001", title: "A leaf node", stage: "verifying" }),
          node({
            id: "P2-N002",
            title: "Verification of A leaf node",
            stage: "specified",
            parent: "P2-N001",
            kind: "check",
          }),
        ],
        tasks: [],
        decisions: [],
      };
      const plan = decideFires(
        state,
        settingsWith({
          repositories: new Map([
            [REPO, { reviewer: REVIEWER_REF, "reviewer-higher": HIGHER_REF }],
          ]),
        }),
        [],
        [],
        NOW,
      );
      expect(plan.attempts).toHaveLength(1);
      expect(plan.attempts[0]).toMatchObject({
        node: { id: "P2-N002" },
        role: "reviewer",
        ref: REVIEWER_REF,
      });
    });
  });
});
