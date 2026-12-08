import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  detectDecisionAnswered,
  detectFeatureDelivery,
  detectNodeVerified,
  detectTaskClaimed,
  flowFigures,
  setFlow,
} from "../src/model/flows.js";
import {
  flowBoundsSchema,
  flowSchema,
  improvementEntrySchema,
  stateSchema,
  type State,
} from "../src/model/schema.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { decision, node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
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
 * Flows (P5-N101, child 7, in the service repository): the optional
 * `flows` record, `flow_set`, the run detectors, `flowFigures`,
 * `flows_read` and the flows page.
 */

const PROJECT = "majodali/project-orchestrator";

function plan(): State {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({ id: "P1-N001", title: "The first line of work", stage: "done" }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
    ],
    decisions: [],
  };
}

function repoWith(state: State, journalLines: string[] = []): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  if (journalLines.length > 0) {
    repo.setFile(SHA_A, journalPathFor(NOW), journalLines.join("\n") + "\n");
  }
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
    view: { reader: repo, now: () => NOW },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await app.request(`/mcp/${PROJECT}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return res.text();
}

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

const BOUNDS = { maxSteps: 3, maxMinutes: 60, needsAtHand: "the brief" };

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the field's bounds (criterion 14)", () => {
  it("accepts a well-formed flow", () => {
    expect(
      flowSchema.safeParse({
        name: "The owner answering a decision",
        steps: ["opened", "closed"],
        bounds: BOUNDS,
      }).success,
    ).toBe(true);
  });

  it("refuses a name of one word", () => {
    expect(
      flowSchema.safeParse({
        name: "Solo",
        steps: ["a"],
        bounds: BOUNDS,
      }).success,
    ).toBe(false);
  });

  it("refuses an empty steps list", () => {
    expect(
      flowSchema.safeParse({
        name: "Two words",
        steps: [],
        bounds: BOUNDS,
      }).success,
    ).toBe(false);
  });

  it("refuses bounds missing needsAtHand", () => {
    expect(
      flowBoundsSchema.safeParse({ maxSteps: 1, maxMinutes: 1 }).success,
    ).toBe(false);
  });

  it("refuses a non-positive maxSteps or maxMinutes", () => {
    expect(flowBoundsSchema.safeParse({ ...BOUNDS, maxSteps: 0 }).success).toBe(
      false,
    );
    expect(
      flowBoundsSchema.safeParse({ ...BOUNDS, maxMinutes: 0 }).success,
    ).toBe(false);
  });

  it("a state file with a flows section still validates, and one without it is unaffected", () => {
    const bare = plan();
    expect(stateSchema.safeParse(bare).success).toBe(true);
    const withFlows: State = {
      ...bare,
      flows: {
        "decision-answered": {
          name: "The owner answering a decision",
          steps: ["opened", "closed"],
          bounds: BOUNDS,
        },
      },
    };
    expect(stateSchema.safeParse(withFlows).success).toBe(true);
  });

  it("refuses a flow id that is not lowercase and hyphenated", () => {
    const bare = plan();
    const withFlows = {
      ...bare,
      flows: {
        "Not Valid": {
          name: "Two words",
          steps: ["a"],
          bounds: BOUNDS,
        },
      },
    };
    expect(stateSchema.safeParse(withFlows).success).toBe(false);
  });

  it("improvementEntrySchema accepts a flow id", () => {
    expect(
      improvementEntrySchema.safeParse({
        id: "IE-1",
        at: "2026-10-30T12:00:00Z",
        source: "owner",
        by: "owner",
        place: { tool: "x" },
        text: "searched for the brief",
        flow: "decision-answered",
      }).success,
    ).toBe(true);
  });
});

describe("flow_set (criteria 2, 3 as line_set's)", () => {
  it("is refused with no open task and no owner's instruction, and commits nothing", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "flow_set", {
      flowId: "decision-answered",
      name: "The owner answering a decision",
      steps: ["opened", "closed"],
      bounds: BOUNDS,
      reason: "define it",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(
      "refused: this write is not under a task",
    );
    expect(repo.commits).toHaveLength(0);
  });

  it("sets an entry under an open task, and journals it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "flow_set", {
      flowId: "decision-answered",
      name: "The owner answering a decision",
      steps: ["opened", "closed"],
      bounds: BOUNDS,
      reason: "define it",
      task: "T001",
      session: "session one",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).flows).toEqual({
      "decision-answered": {
        name: "The owner answering a decision",
        steps: ["opened", "closed"],
        bounds: BOUNDS,
      },
    });
  });

  it("replaces an existing entry, one commit per call", async () => {
    const state = plan();
    state.flows = {
      "decision-answered": {
        name: "Old name here",
        steps: ["a"],
        bounds: BOUNDS,
      },
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const before = repo.commits.length;
    const result = await call(app, "flow_set", {
      flowId: "decision-answered",
      name: "New name here",
      steps: ["opened", "closed"],
      bounds: { ...BOUNDS, maxSteps: 4 },
      reason: "amend it",
      task: "T001",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).flows!["decision-answered"]!.name).toBe(
      "New name here",
    );
    expect(repo.commits).toHaveLength(before + 1);
  });

  it("accepts ownerInstruction in place of a task", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "flow_set", {
      flowId: "feature-delivery",
      name: "Small feature delivery",
      steps: ["added", "done"],
      bounds: { maxSteps: 10, maxMinutes: 60, needsAtHand: "the brief" },
      reason: "the owner's own words",
      ownerInstruction: "define feature-delivery exactly this",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).flows!["feature-delivery"]).toBeDefined();
  });
});

describe("setFlow (pure)", () => {
  it("replaces whatever stood before", () => {
    const state = plan();
    const first = setFlow(state, {
      flowId: "x",
      name: "Two words",
      steps: ["a"],
      bounds: BOUNDS,
      reason: "first",
    });
    expect(first.flow.name).toBe("Two words");
    const second = setFlow(state, {
      flowId: "x",
      name: "Other words",
      steps: ["b"],
      bounds: BOUNDS,
      reason: "second",
    });
    expect(second.event.note).toContain("replaced");
    expect(state.flows!.x!.name).toBe("Other words");
  });
});

describe("detectDecisionAnswered", () => {
  it("excludes a decision with no opened field", () => {
    const result = detectDecisionAnswered(
      [decision({ id: "D1", question: "q", decided: "2026-10-27" })],
      "2026-10-30T12:00:00Z",
    );
    expect(result.closed).toHaveLength(0);
    expect(result.excluded).toBe(1);
  });

  it("reads a closed run as 2 steps, and minutes from opened to decided's day start", () => {
    const result = detectDecisionAnswered(
      [
        decision({
          id: "D1",
          question: "q",
          opened: "2026-10-27T10:00:00Z",
          decided: "2026-10-27",
        }),
      ],
      "2026-10-30T12:00:00Z",
    );
    expect(result.closed).toEqual([{ steps: 2, minutes: 0 }]);
  });

  it("reads an open decision as an ongoing run", () => {
    const result = detectDecisionAnswered(
      [
        decision({
          id: "D1",
          question: "q",
          node: "P1-N001",
          opened: "2026-10-30T11:00:00Z",
        }),
      ],
      "2026-10-30T12:00:00Z",
    );
    expect(result.ongoing).toEqual([
      { node: "P1-N001", stepsSoFar: 1, minutesSoFar: 60 },
    ]);
  });
});

describe("detectTaskClaimed", () => {
  it("counts a bare fire before the claim as one extra step", () => {
    const result = detectTaskClaimed(
      [{ ts: "2026-10-30T10:00:00Z", node: "P1-N001" }],
      [
        {
          ts: "2026-10-30T10:05:00Z",
          node: "P1-N001",
          step: "execute",
          task: "T001",
          sessionId: "s1",
          sessionUrl: "https://example/1",
        },
      ],
      [
        {
          ts: "2026-10-30T10:30:00Z",
          task: "T002",
          node: "P1-N001",
          session: "s2",
        },
      ],
      "2026-10-30T12:00:00Z",
    );
    expect(result.closed).toEqual([{ steps: 3, minutes: 30 }]);
  });

  it("reads an unclaimed offer as an ongoing run", () => {
    const result = detectTaskClaimed(
      [{ ts: "2026-10-30T11:00:00Z", node: "P1-N001" }],
      [],
      [],
      "2026-10-30T12:00:00Z",
    );
    expect(result.ongoing).toEqual([
      { node: "P1-N001", stepsSoFar: 1, minutesSoFar: 60 },
    ]);
  });
});

describe("detectNodeVerified", () => {
  function nodesWith(doneAt: string | null) {
    return [
      node({
        id: "P1-N001",
        title: "A node",
        stage: doneAt ? "done" : "verifying",
        done: doneAt,
      }),
      node({
        id: "P1-N001-check",
        title: "Its check",
        stage: doneAt ? "done" : "verifying",
        kind: "check",
        parent: "P1-N001",
      }),
    ];
  }
  const verifyTask = {
    step: "verify",
    status: "closed",
    node: "P1-N001-check",
    closed: "2026-10-27T10:00:00Z",
  };

  it("reads a closed verify to a done node as a closed run", () => {
    const result = detectNodeVerified(
      nodesWith("2026-10-28"),
      [verifyTask],
      "",
      "2026-10-30T12:00:00Z",
    );
    expect(result.closed).toEqual([{ steps: 2, minutes: 14 * 60 }]);
  });

  it("counts one accept-review in between as an extra step", () => {
    const journal = JSON.stringify({
      ts: "2026-10-27T11:00:00Z",
      event: "state-written",
      node: "P1-N001",
      kind: "accept-review",
    });
    const result = detectNodeVerified(
      nodesWith("2026-10-28"),
      [verifyTask],
      journal,
      "2026-10-30T12:00:00Z",
    );
    expect(result.closed).toEqual([{ steps: 3, minutes: 14 * 60 }]);
  });

  it("reads a verified-but-not-done node as an ongoing run", () => {
    const result = detectNodeVerified(
      nodesWith(null),
      [verifyTask],
      "",
      "2026-10-30T12:00:00Z",
    );
    expect(result.ongoing).toEqual([
      { node: "P1-N001", stepsSoFar: 1, minutesSoFar: 74 * 60 },
    ]);
  });
});

describe("detectFeatureDelivery", () => {
  it("excludes a node with no added field", () => {
    const result = detectFeatureDelivery(
      [
        node({
          id: "P1-N001",
          title: "A node",
          stage: "done",
          done: "2026-10-27",
        }),
      ],
      [],
      "",
      "2026-10-30T12:00:00Z",
    );
    expect(result.excluded).toBe(1);
    expect(result.closed).toHaveLength(0);
  });

  it("counts the node's tasks and owner steps, closed when done", () => {
    const n = node({
      id: "P1-N001",
      title: "A node",
      stage: "done",
      added: "2026-10-27T10:00:00Z",
      done: "2026-10-28",
    });
    const journal = JSON.stringify({
      ts: "2026-10-27T10:30:00Z",
      event: "state-written",
      node: "P1-N001",
      kind: "approve-start",
    });
    const result = detectFeatureDelivery(
      [n],
      [{ node: "P1-N001" }, { node: "P1-N001" }],
      journal,
      "2026-10-30T12:00:00Z",
    );
    expect(result.closed).toEqual([{ steps: 3, minutes: 14 * 60 }]);
  });

  it("reads an added-not-done node as an ongoing run", () => {
    const n = node({
      id: "P1-N001",
      title: "A node",
      stage: "executing",
      added: "2026-10-30T10:00:00Z",
    });
    const result = detectFeatureDelivery(
      [n],
      [{ node: "P1-N001" }],
      "",
      "2026-10-30T12:00:00Z",
    );
    expect(result.ongoing).toEqual([
      { node: "P1-N001", stepsSoFar: 1, minutesSoFar: 120 },
    ]);
  });
});

describe("flowFigures", () => {
  const flow = {
    name: "A flow",
    steps: ["a", "b"],
    bounds: { maxSteps: 2, maxMinutes: 60, needsAtHand: "x" },
  };

  it("answers a reason for an id outside the known set", () => {
    const figure = flowFigures("made-up-flow", flow, null, 0);
    expect(figure.adherence.value).toBeNull();
    expect(figure.adherence.reason).toContain(
      "not one of the service's known flow ids",
    );
  });

  it("answers a reason when nothing has finished", () => {
    const figure = flowFigures(
      "decision-answered",
      flow,
      { closed: [], ongoing: [], excluded: 0 },
      0,
    );
    expect(figure.adherence.value).toBeNull();
    expect(figure.steps.reason).toContain(
      "no run of this flow has finished yet",
    );
  });

  it("reads the share inside bounds, and the median steps and minutes", () => {
    const figure = flowFigures(
      "decision-answered",
      flow,
      {
        closed: [
          { steps: 2, minutes: 30 }, // inside
          { steps: 3, minutes: 90 }, // outside (over both bounds)
        ],
        ongoing: [],
        excluded: 0,
      },
      0,
    );
    expect(figure.adherence.value).toBe(0.5);
    expect(figure.steps.value).toBe(2.5);
    expect(figure.minutes.value).toBe(60);
  });

  it("counts the flow's own improvement entries against adherence", () => {
    const figure = flowFigures(
      "decision-answered",
      flow,
      { closed: [{ steps: 2, minutes: 30 }], ongoing: [], excluded: 0 },
      1, // one recorded departure the service could not see
    );
    // 1 in-bounds run of 2 total (1 closed + 1 entry) = 0.5
    expect(figure.adherence.value).toBe(0.5);
    expect(figure.detail.entries).toBe(1);
  });

  it("carries the flow's own bounds through", () => {
    const figure = flowFigures("decision-answered", flow, null, 0);
    expect(figure.bounds).toEqual(flow.bounds);
  });
});

describe("flows_read, wired end to end", () => {
  function sampleState(): State {
    return {
      schema: 0,
      project: PROJECT,
      nodes: [],
      tasks: [],
      decisions: [
        decision({
          id: "D001",
          question: "q",
          opened: "2026-10-27T10:00:00Z",
          decided: "2026-10-27",
        }),
      ],
      flows: {
        "decision-answered": {
          name: "The owner answering a decision",
          steps: ["opened", "closed"],
          bounds: BOUNDS,
        },
        "no-detector": {
          name: "Not a known kind",
          steps: ["a"],
          bounds: BOUNDS,
        },
      },
    };
  }

  it("answers every flow, known and unknown", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo);
    const result = await call(app, "flows_read");
    expect(result.isError).toBeUndefined();
    const flows = result.structuredContent!.flows as Array<{
      flowId: string;
      adherence: { value: number | null };
    }>;
    const byId = new Map(flows.map((f) => [f.flowId, f]));
    expect(byId.get("decision-answered")!.adherence.value).toBe(1);
    expect(byId.get("no-detector")!.adherence.value).toBeNull();
  });
});

describe("improvement_add's flow field (criterion 14)", () => {
  it("is refused, naming the id, when no such flow is set", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "improvement_add", {
      place: { tool: "x" },
      text: "searched for the brief",
      source: "session",
      session: "s1",
      flow: "no-such-flow",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("no-such-flow");
  });

  it("records the flow on the entry once it exists", async () => {
    const state = plan();
    state.flows = {
      "decision-answered": {
        name: "The owner answering a decision",
        steps: ["a"],
        bounds: BOUNDS,
      },
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "improvement_add", {
      place: { tool: "x" },
      text: "searched for the brief",
      source: "session",
      session: "s1",
      flow: "decision-answered",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements![0]!.flow).toBe("decision-answered");
  });
});

describe("the flows page", () => {
  it("shows a row per flow, with a dash for one with no closed run", async () => {
    const repo = repoWith(plan(), [
      JSON.stringify({
        ts: "2026-10-30T11:00:00Z",
        event: "step-offered",
        node: "P1-N009",
        step: "execute",
      }),
    ]);
    const state = stateAtHead(repo);
    state.flows = {
      "task-claimed": {
        name: "A fired session taking its task",
        steps: ["offered", "claimed"],
        bounds: BOUNDS,
      },
    };
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const app = appOver(repo);
    const html = await get(app, `/view/${OWNER}/${REPO}/flows`);
    expect(html).toContain('data-flow="task-claimed"');
    expect(html).toContain("A fired session taking its task");
    expect(html).toContain("data-flow-ongoing");
  });

  it("is linked from the tree page", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const html = await get(app, `/view/${OWNER}/${REPO}`);
    expect(html).toContain("data-flows-link");
  });
});
