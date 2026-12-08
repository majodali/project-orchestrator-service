import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { WITHHELD } from "../src/review/settings.js";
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
 * The withheld worker account in `plan_read` and `open_decisions`
 * (P6-N069, criteria 6 to 12 and 15): while the blind review setting
 * is on, a read for the session holding the open `verify` task on a
 * node under verification, or below a node that is, withholds the
 * same worker-raised decisions and execute account the claim does
 * (`test/withholdingVerifyClaim.test.ts`); every other read answers
 * exactly as before.
 */

const ORIGINAL_ENV = { ...process.env };
const REVIEWER = "session_reviewer";

/** A verified work node (P1-N002) under verification by `REVIEWER`,
 * its own worker-raised decision and execute task, a done child
 * (P1-N004) with its own worker-raised decision (the higher review's
 * case), and an unrelated node (P1-N001) that is never under
 * verification. */
function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
      node({
        id: "P1-N004",
        title: "A child already done",
        stage: "done",
        parent: "P1-N002",
        done: "2026-11-01",
      }),
    ],
    tasks: [
      task({
        id: "T003",
        node: "P1-N002",
        step: "execute",
        summary: "Built the part.",
        showcase: [{ title: "Report", path: "docs/report.md" }],
      }),
      task({
        id: "T004",
        node: "P1-N003",
        step: "verify",
        status: "open",
        closed: null,
        session: REVIEWER,
      }),
      task({
        id: "T005",
        node: "P1-N004",
        step: "execute",
        summary: "Built the child.",
      }),
    ],
    decisions: [
      decision({
        id: "D900",
        node: "P1-N002",
        question: "The worker's own account of the implementation.",
        options: ["mechanism A", "mechanism B"],
        default: "mechanism A",
        chosen: "mechanism B",
        decided: "2026-10-15",
        rationale: "Asked by T003 at close.",
      }),
      decision({
        id: "D910",
        node: "P1-N004",
        question: "The child's own worker-raised decision.",
        chosen: "the child's own answer",
        decided: "2026-11-01",
        rationale: "Asked by T005 at close.",
      }),
      decision({
        id: "D800",
        node: "P1-N001",
        question: "An unrelated node's own decision.",
        chosen: "kept",
        decided: "2026-10-01",
      }),
    ],
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function withReview(
  repo: FakeRepository,
  review: Record<string, unknown>,
): void {
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({ review }),
  );
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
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
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("plan_read, off (criterion 1)", () => {
  it("answers in full: no accountWithheld, no mark on the worker's decision or task", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const read = await call(app, "plan_read", {
      node: "P1-N002",
      session: REVIEWER,
    });
    const n = read.structuredContent!.node as Record<string, unknown>;
    expect(n.accountWithheld).toBeUndefined();
    const decisions = n.decisions as Array<Record<string, unknown>>;
    expect(decisions.find((d) => d.id === "D900")!.chosen).toBe("mechanism B");
    const tasks = n.tasks as Array<Record<string, unknown>>;
    expect(tasks.find((t) => t.id === "T003")!.summary).toBe("Built the part.");
  });
});

describe("plan_read, on (criteria 7, 9, 10 and 11)", () => {
  it("withholds the worker's decision and the execute task's account for the session holding the verify task", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const read = await call(app, "plan_read", {
      node: "P1-N002",
      session: REVIEWER,
    });
    const n = read.structuredContent!.node as Record<string, unknown>;
    const decisions = n.decisions as Array<Record<string, unknown>>;
    const d900 = decisions.find((d) => d.id === "D900")!;
    expect(d900).toMatchObject({
      id: "D900",
      node: "P1-N002",
      decided: "2026-10-15",
      question: WITHHELD,
      options: WITHHELD,
      default: WITHHELD,
      chosen: WITHHELD,
      rationale: WITHHELD,
    });
    const tasks = n.tasks as Array<Record<string, unknown>>;
    const t003 = tasks.find((t) => t.id === "T003")!;
    expect(t003.summary).toBe(WITHHELD);
    expect(t003.showcase).toBe(WITHHELD);
    expect(t003.id).toBe("T003");
    expect(t003.step).toBe("execute");
  });

  it("withholds the same for a higher review reading a done child (criterion 7)", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const read = await call(app, "plan_read", {
      node: "P1-N004",
      session: REVIEWER,
    });
    const n = read.structuredContent!.node as Record<string, unknown>;
    const decisions = n.decisions as Array<Record<string, unknown>>;
    expect(decisions.find((d) => d.id === "D910")!.chosen).toBe(WITHHELD);
    const tasks = n.tasks as Array<Record<string, unknown>>;
    expect(tasks.find((t) => t.id === "T005")!.summary).toBe(WITHHELD);
  });

  it("withholds fail closed, naming why, for a read naming no session (criterion 8)", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const read = await call(app, "plan_read", { node: "P1-N002" });
    const n = read.structuredContent!.node as Record<string, unknown>;
    expect(n.accountWithheld).toBe("withheld for want of a session");
    const decisions = n.decisions as Array<Record<string, unknown>>;
    expect(decisions.find((d) => d.id === "D900")!.chosen).toBe(WITHHELD);
  });

  it("answers in full for a session that is not the one holding the verify task", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const read = await call(app, "plan_read", {
      node: "P1-N002",
      session: "session_unrelated",
    });
    const n = read.structuredContent!.node as Record<string, unknown>;
    expect(n.accountWithheld).toBeUndefined();
    const decisions = n.decisions as Array<Record<string, unknown>>;
    expect(decisions.find((d) => d.id === "D900")!.chosen).toBe("mechanism B");
  });

  it("answers in full for a node neither under verification nor below one (criterion 11)", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const read = await call(app, "plan_read", { node: "P1-N001" });
    const n = read.structuredContent!.node as Record<string, unknown>;
    expect(n.accountWithheld).toBeUndefined();
    const decisions = n.decisions as Array<Record<string, unknown>>;
    expect(decisions.find((d) => d.id === "D800")!.chosen).toBe("kept");
  });
});

describe("plan_read, a failed journal read never fails the read (criterion 15)", () => {
  it("names the failure, and still withholds fail closed from the rationale alone", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    repo.failRead = { path: journalPathFor(NOW), status: 500 };
    const app = appOver(repo);
    const read = await call(app, "plan_read", {
      node: "P1-N002",
      session: REVIEWER,
    });
    expect(read.isError).toBeFalsy();
    const n = read.structuredContent!.node as Record<string, unknown>;
    expect(n.journalUnreadable).toContain("could not fetch");
    const decisions = n.decisions as Array<Record<string, unknown>>;
    expect(decisions.find((d) => d.id === "D900")!.chosen).toBe(WITHHELD);
  });
});

describe("open_decisions (criterion 12)", () => {
  function planWithOpenDecision(): State {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D920",
        node: "P1-N002",
        question: "The worker's own open account.",
        options: ["x", "y"],
        default: "x",
        rationale: "Asked by T003 at close.",
      }),
      decision({
        id: "D821",
        node: "P1-N001",
        question: "An unrelated node's own open decision.",
        default: "yes",
      }),
    );
    return state;
  }

  it("off: answers every open decision's text in full", async () => {
    const repo = repoWith(planWithOpenDecision());
    const app = appOver(repo);
    const result = await call(app, "open_decisions", { session: REVIEWER });
    const decisions = result.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    expect(decisions.find((d) => d.id === "D920")!.question).toBe(
      "The worker's own open account.",
    );
  });

  it("on: withholds the worker-raised open decision for the session holding the verify task, keeping id, node, nodeTitle, task and session", async () => {
    const repo = repoWith(planWithOpenDecision());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const result = await call(app, "open_decisions", { session: REVIEWER });
    const decisions = result.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    const d920 = decisions.find((d) => d.id === "D920")!;
    expect(d920).toMatchObject({
      id: "D920",
      node: "P1-N002",
      nodeTitle: "The part to build",
      question: WITHHELD,
      options: WITHHELD,
      default: WITHHELD,
      task: "T003",
    });
    const d821 = decisions.find((d) => d.id === "D821")!;
    expect(d821.question).toBe("An unrelated node's own open decision.");
  });

  it("answers in full for a session that is not the one holding the verify task", async () => {
    const repo = repoWith(planWithOpenDecision());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const result = await call(app, "open_decisions", {
      session: "session_unrelated",
    });
    const decisions = result.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    expect(decisions.find((d) => d.id === "D920")!.question).toBe(
      "The worker's own open account.",
    );
  });

  it("on, with node: withholds the same, scoped to that node's own open decisions", async () => {
    const repo = repoWith(planWithOpenDecision());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const result = await call(app, "open_decisions", {
      node: "P1-N002",
      session: REVIEWER,
    });
    const decisions = result.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    expect(decisions.map((d) => d.id)).toEqual(["D920"]);
    expect(decisions[0]).toMatchObject({
      id: "D920",
      node: "P1-N002",
      nodeTitle: "The part to build",
      question: WITHHELD,
      options: WITHHELD,
      default: WITHHELD,
      task: "T003",
    });
  });

  it("a failed journal read never fails the call, naming it, and withholds fail closed for want of a line (criterion 15)", async () => {
    const repo = repoWith(planWithOpenDecision());
    withReview(repo, { withholdWorkerAccount: true });
    repo.failRead = { path: journalPathFor(NOW), status: 500 };
    const app = appOver(repo);
    const result = await call(app, "open_decisions", { session: REVIEWER });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.journalUnreadable).toContain(
      "could not fetch",
    );
    const decisions = result.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    // The rationale alone still names the origin, so D920 withholds the
    // same whether or not the journal itself could be read.
    expect(decisions.find((d) => d.id === "D920")!.question).toBe(WITHHELD);
  });
});

describe("the claim and plan_read withhold the same decision the same way (criterion 13)", () => {
  it("marks D900 withheld identically in both, once the reviewer's own session holds the verify task", async () => {
    const state = plan();
    state.tasks = state.tasks.filter((t) => t.id !== "T004");
    const repo = repoWith(state);
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const claim = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      session: REVIEWER,
      taken: "assistant",
    });
    expect(claim.isError).toBeFalsy();
    const claimDecisions = claim.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    const claimD900 = claimDecisions.find((d) => d.id === "D900")!;

    const read = await call(app, "plan_read", {
      node: "P1-N002",
      session: REVIEWER,
    });
    const readDecisions = (
      read.structuredContent!.node as Record<string, unknown>
    ).decisions as Array<Record<string, unknown>>;
    const readD900 = readDecisions.find((d) => d.id === "D900")!;

    for (const key of [
      "question",
      "options",
      "default",
      "chosen",
      "rationale",
    ]) {
      expect(claimD900[key]).toBe(WITHHELD);
      expect(readD900[key]).toBe(WITHHELD);
    }
  });

  it("marks D920, an open decision, withheld identically in plan_read and open_decisions — the claim's own envelope carries only decided decisions, so it cannot hold this one, but the same helper governs all three", async () => {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D920",
        node: "P1-N002",
        question: "The worker's own open account.",
        options: ["x", "y"],
        default: "x",
        rationale: "Asked by T003 at close.",
      }),
    );
    const repo = repoWith(state);
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);

    const read = await call(app, "plan_read", {
      node: "P1-N002",
      session: REVIEWER,
    });
    const readDecisions = (
      read.structuredContent!.node as Record<string, unknown>
    ).decisions as Array<Record<string, unknown>>;
    const readD920 = readDecisions.find((d) => d.id === "D920")!;

    const openResult = await call(app, "open_decisions", {
      node: "P1-N002",
      session: REVIEWER,
    });
    const openDecisions = openResult.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    const openD920 = openDecisions.find((d) => d.id === "D920")!;

    for (const key of ["question", "options", "default"]) {
      expect(readD920[key]).toBe(WITHHELD);
      expect(openD920[key]).toBe(WITHHELD);
    }
  });
});

describe("the view reads every word, whatever the setting (criterion 14)", () => {
  it("shows the worker-raised decision's full question in the node panel", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = createApp({ view: { reader: repo, now: () => NOW } });
    const res = await app.request(`/view/${OWNER}/${REPO}/api/node/P1-N002`, {
      headers: { Cookie: validCookie() },
    });
    const html = await res.text();
    expect(html).toContain("own account of the implementation.");
    expect(html).toContain("mechanism B");
  });
});
