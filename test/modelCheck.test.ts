import { describe, expect, it } from "vitest";

import {
  attentionReason,
  changedNodesSince,
  checkRepository,
  checkState,
  classifyAll,
  nodesById,
  nodesDoneByLine,
  nodesDonePerDay,
  nodesFinishedWithinDays,
  openTaskByNode,
  recentlyFinished,
  recentlyFinishedKind,
  tasksClosedWithinDays,
  verificationStatusOf,
  type Finding,
} from "../src/model/check.js";
import { decision, task } from "./support/states.js";
import {
  renderBacklog,
  renderPlan,
  renderRegister,
} from "../src/model/render.js";
import { formatState, type Node, type State } from "../src/model/schema.js";

function node(
  partial: Partial<Node> & Pick<Node, "id" | "title" | "stage">,
): Node {
  return {
    outcome: "The thing exists and works.",
    parent: null,
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: null,
    note: null,
    ...partial,
  };
}

function state(partial: Partial<State> = {}): State {
  return {
    schema: 0,
    project: "majodali/example",
    nodes: [
      node({
        id: "P1-N001",
        title: "The root of the plan",
        stage: "broken-down",
      }),
      node({
        id: "P1-N002",
        title: "The first part done",
        stage: "done",
        parent: "P1-N001",
        done: "2026-11-01",
      }),
      node({
        id: "P1-N003",
        title: "The second part ready",
        stage: "specified",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N004",
        title: "The third part waits",
        stage: "identified",
        parent: "P1-N001",
        after: ["P1-N003"],
        outcome: null,
      }),
    ],
    tasks: [],
    decisions: [],
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
    ...partial,
  };
}

function messages(
  findings: Finding[],
  severity?: Finding["severity"],
): string[] {
  return findings
    .filter((f) => !severity || f.severity === severity)
    .map((f) => `${f.invariant} ${f.subject ?? "-"} ${f.message}`);
}

describe("checkState", () => {
  it("accepts a well-formed state", () => {
    const { findings } = checkState(state());
    expect(findings).toEqual([]);
  });

  it("validates a node's repository absent and set, defaulting to null (P2-N055)", () => {
    const absent = checkState(state());
    expect(absent.findings).toEqual([]);
    expect(
      absent.state!.nodes.find((n) => n.id === "P1-N003")!.repository,
    ).toBeNull();
    const withRepo = state({
      nodes: state().nodes.map((n) =>
        n.id === "P1-N003"
          ? { ...n, repository: "majodali/project-orchestrator-service" }
          : n,
      ),
    });
    const { state: parsed, findings } = checkState(withRepo);
    expect(findings).toEqual([]);
    expect(parsed!.nodes.find((n) => n.id === "P1-N003")!.repository).toBe(
      "majodali/project-orchestrator-service",
    );
    expect(formatState(parsed!)).toContain(
      '"repository": "majodali/project-orchestrator-service"',
    );
  });

  it("reports schema failures as invariant 1 with the path", () => {
    const bad = { ...state(), nodes: [{ id: "nope" }] };
    const { state: parsed, findings } = checkState(bad);
    expect(parsed).toBeNull();
    expect(findings.every((f) => f.invariant === 1)).toBe(true);
    expect(messages(findings).some((m) => m.includes("nodes.0.id"))).toBe(true);
  });

  it("rejects an unknown stage", () => {
    const bad = JSON.parse(JSON.stringify(state())) as {
      nodes: Array<{ stage: string }>;
    };
    bad.nodes[0]!.stage = "executing-ish";
    expect(checkState(bad).state).toBeNull();
  });

  it("finds duplicate identifiers, missing parents and cycles", () => {
    const s = state();
    s.nodes.push(
      node({
        id: "P1-N002",
        title: "A duplicate of the first",
        stage: "identified",
        outcome: null,
      }),
    );
    s.nodes[2]!.after = ["P1-N004"]; // 3 -> 4 -> 3
    s.nodes[1]!.parent = "P9-N999";
    const found = messages(checkState(s).findings, "violation");
    expect(found).toContainEqual(
      expect.stringContaining("duplicate node identifier P1-N002"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("parent P9-N999 is not a node"),
    );
    expect(found).toContainEqual(expect.stringContaining("dependency cycle"));
  });

  it("requires an interior stage on a node with children, and a specified parent for a child past identified", () => {
    const s = state();
    s.nodes[0]!.stage = "planned";
    const found = messages(checkState(s).findings, "violation");
    expect(found).toContainEqual(
      expect.stringContaining(
        "3 P1-N001 has 3 child node(s) but stage is planned",
      ),
    );
    expect(found).toContainEqual(
      expect.stringContaining(
        "3 P1-N002 is done under parent P1-N001, which is planned",
      ),
    );
  });

  it("requires a title of three words and an outcome from planned on, within the bound", () => {
    const s = state();
    s.nodes[2]!.title = "Parser";
    s.nodes[2]!.outcome = null;
    s.nodes[1]!.outcome = Array.from({ length: 41 }, () => "word").join(" ");
    const found = messages(checkState(s).findings, "violation");
    expect(found).toContainEqual(
      expect.stringContaining("4 P1-N003 title has 1 word(s)"),
    );
    s.nodes[2]!.title = "Child C";
    expect(messages(checkState(s).findings, "violation")).toContainEqual(
      expect.stringContaining('4 P1-N003 title "Child C" is an identifier'),
    );
    expect(found).toContainEqual(
      expect.stringContaining(
        "4 P1-N003 is specified and has no outcome sentence",
      ),
    );
    expect(found).toContainEqual(
      expect.stringContaining("4 P1-N002 outcome has 41 words"),
    );
  });

  it("does not require an outcome of an identified or parked node", () => {
    const s = state();
    s.nodes.push(
      node({
        id: "P1-N005",
        title: "A parked idea for later",
        stage: "parked",
        parent: "P1-N001",
        outcome: null,
      }),
    );
    expect(messages(checkState(s).findings, "violation")).toEqual([]);
  });

  it("classifies every node once, by precedence", () => {
    const s = state();
    s.nodes.push(
      node({
        id: "P1-N005",
        title: "A gated part waiting",
        stage: "planned",
        parent: "P1-N001",
        hold: { kind: "gated", reason: "owner review" },
      }),
      node({
        id: "P1-N006",
        title: "A blocked part waiting",
        stage: "planned",
        parent: "P1-N001",
        hold: { kind: "blocked", reason: "no credential" },
      }),
    );
    s.tasks.push({
      id: "T001",
      node: "P1-N003",
      step: "execute",
      status: "open",
      role: null,
      model: null,
      tokens: { in: null, out: null },
      opened: "2026-11-09T10:00:00Z",
      closed: null,
      ref: null,
      pr: null,
      summary: null,
      notes: null,
    });
    const classes = classifyAll(s);
    expect(classes.get("P1-N001")).toBe("in-progress");
    expect(classes.get("P1-N002")).toBe("done");
    expect(classes.get("P1-N003")).toBe("in-flight");
    expect(classes.get("P1-N004")).toBe("waiting");
    expect(classes.get("P1-N005")).toBe("gated");
    expect(classes.get("P1-N006")).toBe("blocked");
    expect(messages(checkState(s).findings, "violation")).toEqual([]);
  });

  it("classifies a ready node whose start needs approval as waiting on the owner", () => {
    const s = state();
    s.nodes[2]!.start = "approve";
    expect(classifyAll(s).get("P1-N003")).toBe("gated");
    expect(attentionReason(s.nodes[2]!)).toBe(
      "start needs the owner's approval",
    );
    s.nodes[2]!.hold = { kind: "gated", reason: "the plan gate" };
    expect(attentionReason(s.nodes[2]!)).toBe("the plan gate");
  });

  it("classifies a node needing approval as gated even while it also waits on an unfinished dependency, still naming what it waits on (P5-N085)", () => {
    const s = state();
    // P1-N004 already waits on P1-N003, which is not done.
    s.nodes[3]!.start = "approve";
    const classes = classifyAll(s);
    expect(classes.get("P1-N004")).toBe("gated");
    expect(s.nodes[3]!.after).toEqual(["P1-N003"]);
    expect(attentionReason(s.nodes[3]!)).toBe(
      "start needs the owner's approval",
    );
    // With the approval need removed, the same unfinished dependency
    // alone classifies the node "waiting" (the shape with only a
    // dependency, pinned here beside the shape with both).
    s.nodes[3]!.start = "auto";
    expect(classifyAll(s).get("P1-N004")).toBe("waiting");
  });

  it("warns when a hold and an open task compete for a node's class", () => {
    const s = state();
    s.nodes[2]!.hold = { kind: "gated", reason: "review" };
    s.tasks.push({
      id: "T001",
      node: "P1-N003",
      step: "execute",
      status: "open",
      role: null,
      model: null,
      tokens: { in: null, out: null },
      opened: null,
      closed: null,
      ref: null,
      pr: null,
      summary: null,
      notes: null,
    });
    const warnings = messages(checkState(s).findings, "warning");
    expect(warnings).toContainEqual(
      expect.stringContaining("5 P1-N003 is gated and has an open task (T001)"),
    );
  });

  it("checks tasks: node exists, one open per node, closing times, summary bound", () => {
    const s = state();
    const base = {
      step: "execute" as const,
      role: null,
      model: null,
      tokens: { in: null, out: null },
      opened: "2026-11-09T10:00:00Z",
      ref: null,
      pr: null,
      summary: null,
      notes: null,
    };
    s.tasks.push(
      { ...base, id: "T001", node: "P1-N003", status: "open", closed: null },
      { ...base, id: "T002", node: "P1-N003", status: "open", closed: null },
      { ...base, id: "T003", node: "P9-N001", status: "closed", closed: null },
      {
        ...base,
        id: "T004",
        node: "P1-N002",
        status: "closed",
        closed: "2026-11-09T09:00:00Z",
        summary: Array.from({ length: 61 }, () => "w").join(" "),
      },
    );
    const found = messages(checkState(s).findings, "violation");
    expect(found).toContainEqual(
      expect.stringContaining("6 P1-N003 has 2 open tasks (T001, T002)"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("6 T003 node P9-N001 is not a node"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("6 T003 is closed and has no closing time"),
    );
    expect(found).toContainEqual(
      expect.stringContaining(
        "6 T004 closed (2026-11-09T09:00:00Z) before opened",
      ),
    );
    expect(found).toContainEqual(
      expect.stringContaining("6 T004 summary has 61 words"),
    );
  });

  it("checks decisions: a default when open, a date when closed, a real node", () => {
    const s = state();
    const base = {
      options: [],
      rationale: null,
      standing: false,
      source: null,
    };
    s.decisions.push(
      {
        ...base,
        id: "D001",
        node: null,
        question: "Open with no default?",
        default: null,
        chosen: null,
        decided: null,
      },
      {
        ...base,
        id: "D002",
        node: "P9-N001",
        question: "Closed with no date?",
        default: "yes",
        chosen: "yes",
        decided: null,
      },
      {
        ...base,
        id: "D003",
        node: "P1-N003",
        question: "Open with a date?",
        default: "yes",
        chosen: null,
        decided: "2026-11-09",
      },
    );
    const found = messages(checkState(s).findings, "violation");
    expect(found).toContainEqual(
      expect.stringContaining("7 D001 is open and has no default"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("7 D002 node P9-N001 is not a node"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("7 D002 is closed and has no decision date"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("7 D003 is open and carries a decision date"),
    );
  });

  it("checks decision replacement (P2-N129): the target exists and is closed, replacedBy mirrors it, no cycle", () => {
    const s = state();
    s.decisions.push(
      decision({
        id: "D010",
        question: "Replaces a decision that does not exist?",
        chosen: "yes",
        decided: "2026-12-01",
        replaces: "D999",
      }),
      decision({
        id: "D020",
        question: "Still open?",
        chosen: null,
        decided: null,
        default: "yes",
      }),
      decision({
        id: "D021",
        question: "Replaces the still-open D020?",
        chosen: "yes",
        decided: "2026-12-01",
        replaces: "D020",
      }),
      decision({
        id: "D030",
        question: "Closed, with no mirroring replacedBy?",
        chosen: "yes",
        decided: "2026-11-01",
      }),
      decision({
        id: "D031",
        question: "Replaces D030, but D030 was not updated?",
        chosen: "yes",
        decided: "2026-12-01",
        replaces: "D030",
        // D030.replacedBy is left unset, so the pair does not mirror.
      }),
      decision({
        id: "D040",
        question: "The first half of a replacement cycle?",
        chosen: "yes",
        decided: "2026-12-01",
        replaces: "D041",
        replacedBy: "D041",
      }),
      decision({
        id: "D041",
        question: "The second half, replacing D040 back?",
        chosen: "yes",
        decided: "2026-12-01",
        replaces: "D040",
        replacedBy: "D040",
      }),
    );
    const found = messages(checkState(s).findings, "violation");
    expect(found).toContainEqual(
      expect.stringContaining("7 D010 replaces D999, which is not a decision"),
    );
    expect(found).toContainEqual(
      expect.stringContaining("7 D021 replaces D020, which is still open"),
    );
    expect(found).toContainEqual(
      expect.stringContaining(
        "7 D031 replaces D030, but its replacedBy is unset, not D031",
      ),
    );
    expect(found.some((m) => m.includes("replacement cycle"))).toBe(true);
  });

  it("accepts a decision that replaces another closed one, with the pair mirrored", () => {
    const s = state();
    s.decisions.push(
      decision({
        id: "D050",
        question: "The old answer?",
        chosen: "the old way",
        decided: "2026-11-01",
        replacedBy: "D051",
      }),
      decision({
        id: "D051",
        question: "The old answer?",
        chosen: "the new way",
        decided: "2026-12-01",
        replaces: "D050",
      }),
    );
    expect(checkState(s).findings).toEqual([]);
  });
});

describe("invariant 18, the improvement list (P5-N111, criterion 7)", () => {
  function entries(n: number): State["improvements"] {
    return Array.from({ length: n }, (_, i) => ({
      id: `IE-${i + 1}`,
      at: "2026-12-07T00:00:00Z",
      source: "service" as const,
      by: "the service",
      place: { tool: "fire" },
      text: `Entry ${i + 1}`,
    }));
  }

  it("raises no warning under 200 open entries", () => {
    const s = state({ improvements: entries(199) });
    expect(checkState(s).findings.some((f) => f.invariant === 18)).toBe(false);
  });

  it("warns, naming the count, at 200 or more open entries, never an error", () => {
    const s = state({ improvements: entries(200) });
    const found = checkState(s).findings.filter((f) => f.invariant === 18);
    expect(found).toHaveLength(1);
    expect(found[0]!.severity).toBe("warning");
    expect(found[0]!.message).toContain("200");
  });
});

describe("recentlyFinished (D222's quasi-status)", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");

  it("is true when the node's own task closed within 24 hours", () => {
    const s = state();
    s.tasks.push(
      task({ id: "T001", node: "P1-N003", closed: "2026-11-10T06:00:00Z" }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinished(n, s, NOW)).toBe(true);
  });

  it("is false when the task closed more than 24 hours ago", () => {
    const s = state();
    s.tasks.push(
      task({ id: "T001", node: "P1-N003", closed: "2026-11-09T06:00:00Z" }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinished(n, s, NOW)).toBe(false);
  });

  it("ignores a task closed in the future relative to `nowMs`", () => {
    const s = state();
    s.tasks.push(
      task({ id: "T001", node: "P1-N003", closed: "2026-11-11T06:00:00Z" }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinished(n, s, NOW)).toBe(false);
  });

  it("ignores another node's task", () => {
    const s = state();
    s.tasks.push(
      task({ id: "T001", node: "P1-N001", closed: "2026-11-10T06:00:00Z" }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinished(n, s, NOW)).toBe(false);
  });

  it("is true for a node that reached done today, with no task of its own recorded", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N002")!; // done, no task
    n.done = "2026-11-10"; // same UTC date as `NOW`
    expect(recentlyFinished(n, s, NOW)).toBe(true);
  });

  it("is false for a node done on an earlier day", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N002")!;
    expect(n.done).toBe("2026-11-01"); // the fixture's own done date
    expect(recentlyFinished(n, s, NOW)).toBe(false);
  });

  it("is false for a node with no task and no done date", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinished(n, s, NOW)).toBe(false);
  });

  it("is true for a node whose verification (its check child's verify task) closed blocked", () => {
    const s = state();
    s.nodes.push(
      node({
        id: "P1-N003-CHECK",
        kind: "check",
        title: "Verification of the second part",
        stage: "verifying",
        parent: "P1-N003",
      }),
    );
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003-CHECK",
        step: "verify",
        status: "blocked",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinished(n, s, NOW)).toBe(true);
  });
});

describe("nodesFinishedWithinDays (the highlights panel's figures, P5-N052)", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");

  it("counts a node done today within 1 day", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    n.stage = "done";
    n.done = "2026-11-10";
    expect(nodesFinishedWithinDays(s, NOW, 1)).toBe(1);
  });

  it("does not count a node done 10 days ago within a 1-day or 7-day window", () => {
    const s = state();
    // P1-N002 is already done, 2026-11-01: 9 days before NOW.
    expect(nodesFinishedWithinDays(s, NOW, 1)).toBe(0);
    expect(nodesFinishedWithinDays(s, NOW, 7)).toBe(0);
  });

  it("counts a node done within the last 7 days but not within the last 1", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    n.stage = "done";
    n.done = "2026-11-05"; // 5 days before NOW
    expect(nodesFinishedWithinDays(s, NOW, 1)).toBe(0);
    expect(nodesFinishedWithinDays(s, NOW, 7)).toBe(1);
  });

  it("ignores a check node's own done date: check nodes count in no total", () => {
    const s = state();
    s.nodes.push(
      node({
        id: "P1-N003-CHECK",
        kind: "check",
        title: "Verification of the second part",
        stage: "done",
        parent: "P1-N003",
        done: "2026-11-10",
      }),
    );
    expect(nodesFinishedWithinDays(s, NOW, 1)).toBe(0);
  });

  it("ignores a node with no done date, however wide the window", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(n.done).toBeNull();
    expect(nodesFinishedWithinDays(s, NOW, 365)).toBe(1); // P1-N002 alone
  });
});

describe("tasksClosedWithinDays (the progress strip, P5-N066, criterion 2)", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");

  it("counts a task closed within the window", () => {
    const s = state();
    s.tasks.push(
      task({ id: "T001", node: "P1-N003", closed: "2026-11-10T06:00:00Z" }),
    );
    expect(tasksClosedWithinDays(s, NOW, 1)).toBe(1);
  });

  it("does not count a task closed outside the window", () => {
    const s = state();
    s.tasks.push(
      task({ id: "T001", node: "P1-N003", closed: "2026-11-08T06:00:00Z" }),
    );
    expect(tasksClosedWithinDays(s, NOW, 1)).toBe(0);
  });

  it("does not count an open task, with no closed timestamp", () => {
    const s = state();
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
    );
    expect(tasksClosedWithinDays(s, NOW, 1)).toBe(0);
  });

  it("counts a task closed as blocked or needs-judgment, not only closed", () => {
    const s = state();
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "blocked",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    expect(tasksClosedWithinDays(s, NOW, 1)).toBe(1);
  });
});

describe("nodesDoneByLine (the progress strip, P5-N066, criterion 1)", () => {
  function twoLineState(): State {
    return {
      schema: 0,
      project: "majodali/example",
      nodes: [
        node({ id: "P1-N001", title: "Done", stage: "done" }),
        node({ id: "P1-N002", title: "Not done", stage: "specified" }),
        node({ id: "P2-N001", title: "Done", stage: "done" }),
        node({ id: "P2-N002", title: "Done", stage: "done" }),
        node({ id: "P2-N003", title: "Not done", stage: "specified" }),
      ],
      tasks: [],
      decisions: [],
    };
  }

  it("groups by the P<n> prefix, counting each line's done against its total", () => {
    const s = twoLineState();
    const classes = classifyAll(s);
    expect(nodesDoneByLine(s, classes)).toEqual([
      { line: "P1", done: 1, total: 2 },
      { line: "P2", done: 2, total: 3 },
    ]);
  });

  it("orders lines numerically, not lexicographically (P2 before P10)", () => {
    const s: State = {
      schema: 0,
      project: "majodali/example",
      nodes: [
        node({ id: "P10-N001", title: "Done", stage: "done" }),
        node({ id: "P2-N001", title: "Done", stage: "done" }),
      ],
      tasks: [],
      decisions: [],
    };
    const classes = classifyAll(s);
    expect(nodesDoneByLine(s, classes).map((l) => l.line)).toEqual([
      "P2",
      "P10",
    ]);
  });

  it("counts a check node in no line's total", () => {
    const s = twoLineState();
    s.nodes.push(
      node({
        id: "P1-N001-CHECK",
        kind: "check",
        title: "Verification",
        stage: "done",
        parent: "P1-N001",
      }),
    );
    const classes = classifyAll(s);
    expect(nodesDoneByLine(s, classes).find((l) => l.line === "P1")).toEqual({
      line: "P1",
      done: 1,
      total: 2,
    });
  });

  it("orders lines by state.lineOrder when given, not ascending (P5-N099, criterion 5)", () => {
    const s = twoLineState();
    s.lineOrder = ["P2", "P1"];
    const classes = classifyAll(s);
    expect(nodesDoneByLine(s, classes).map((l) => l.line)).toEqual([
      "P2",
      "P1",
    ]);
  });
});

describe("nodesDonePerDay (the progress strip's chart, P5-N066, criterion 3)", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");

  it("answers one bucket per day, oldest first, ending today", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N002")!;
    n.done = "2026-11-10"; // today
    expect(nodesDonePerDay(s, NOW, 14)).toHaveLength(14);
    expect(nodesDonePerDay(s, NOW, 14).at(-1)).toBe(1);
  });

  it("buckets a node at the oldest day the window carries", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N002")!;
    n.done = "2026-10-28"; // 13 days before NOW: the oldest bucket of 14
    const counts = nodesDonePerDay(s, NOW, 14);
    expect(counts[0]).toBe(1);
    expect(counts.slice(1)).toEqual(new Array(13).fill(0));
  });

  it("drops a node done before the window, however wide the done total is", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N002")!;
    n.done = "2026-10-27"; // 14 days before NOW: one day too old for 14
    expect(nodesDonePerDay(s, NOW, 14)).toEqual(new Array(14).fill(0));
  });

  it("counts no node with no done date", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(n.done).toBeNull();
    expect(nodesDonePerDay(s, NOW, 14).reduce((a, b) => a + b, 0)).toBe(1); // P1-N002 alone, from the base fixture
  });
});

describe("recentlyFinishedKind (the specification's stronger mark, 'Nodes worked on unattended, and rework')", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");

  it("is null for a node that carries no quasi-status at all", () => {
    const s = state();
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinishedKind(n, s, NOW)).toBeNull();
  });

  it("is 'advanced' for a node whose own task simply closed", () => {
    const s = state();
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "closed",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinishedKind(n, s, NOW)).toBe("advanced");
  });

  it("is 'questioned' for a node whose own task closed needs-judgment", () => {
    const s = state();
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "needs-judgment",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinishedKind(n, s, NOW)).toBe("questioned");
  });

  it("is 'questioned' for a node whose own task closed blocked", () => {
    const s = state();
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "blocked",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinishedKind(n, s, NOW)).toBe("questioned");
  });

  it("is 'questioned' for a node whose verification (its check child's verify task) closed blocked", () => {
    const s = state();
    s.nodes.push(
      node({
        id: "P1-N003-CHECK",
        kind: "check",
        title: "Verification of the second part",
        stage: "verifying",
        parent: "P1-N003",
      }),
    );
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003-CHECK",
        step: "verify",
        status: "blocked",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinishedKind(n, s, NOW)).toBe("questioned");
  });

  it("does not borrow 'questioned' from another node's failed verification", () => {
    const s = state();
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        status: "closed",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    s.nodes.push(
      node({
        id: "P1-N004-CHECK",
        kind: "check",
        title: "Verification of the third part",
        stage: "verifying",
        parent: "P1-N004",
      }),
    );
    s.tasks.push(
      task({
        id: "T002",
        node: "P1-N004-CHECK",
        step: "verify",
        status: "blocked",
        closed: "2026-11-10T06:00:00Z",
      }),
    );
    const n = s.nodes.find((x) => x.id === "P1-N003")!;
    expect(recentlyFinishedKind(n, s, NOW)).toBe("advanced");
  });
});

describe("changedNodesSince (node P5-N019, X2: the nodes changed since a SHA, for the script's localStorage comparison, D224)", () => {
  it("is empty for two identical readings", () => {
    const s = state();
    expect(changedNodesSince(s, s)).toEqual([]);
  });

  it("names a node whose stage changed, and leaves an unchanged one out", () => {
    const before = state();
    const after = state();
    after.nodes.find((n) => n.id === "P1-N003")!.stage = "executing";
    expect(changedNodesSince(before, after)).toEqual(["P1-N003"]);
  });

  it("names a node that is new", () => {
    const before = state();
    const after = state();
    after.nodes.push(
      node({
        id: "P1-N005",
        title: "A newly added part",
        stage: "identified",
        parent: "P1-N001",
      }),
    );
    expect(changedNodesSince(before, after)).toContain("P1-N005");
  });

  it("names a node whose own task changed, even with its fields unchanged", () => {
    const before = state();
    const after = state();
    after.tasks.push(
      task({ id: "T001", node: "P1-N003", status: "open", closed: null }),
    );
    expect(changedNodesSince(before, after)).toEqual(["P1-N003"]);
  });

  it("names a node whose open decision changed", () => {
    const before = state();
    before.decisions.push(
      decision({ id: "D001", node: "P1-N003", question: "Which way?" }),
    );
    const after = state();
    after.decisions.push(
      decision({
        id: "D001",
        node: "P1-N003",
        question: "Which way?",
        chosen: "this way",
      }),
    );
    expect(changedNodesSince(before, after)).toEqual(["P1-N003"]);
  });
});

describe("checkRepository", () => {
  it("reports a missing document and a stale rendering", () => {
    const s = state();
    s.nodes[0]!.docs.plan = "docs/plans/missing.md";
    const files = new Map<string, string>([
      ["docs/plan-register.md", "stale"],
      ["docs/plan.md", renderPlan(s)],
    ]);
    // The Backlog is absent: a third rendering the check requires.
    const findings = checkRepository(
      s,
      "/nonexistent",
      (p) => files.get(p) ?? null,
    );
    const found = messages(findings);
    expect(found).toContainEqual(
      expect.stringContaining(
        "8 P1-N001 plan document docs/plans/missing.md does not exist",
      ),
    );
    expect(found).toContainEqual(
      expect.stringContaining(
        "9 - docs/plan-register.md differs from the rendering",
      ),
    );
    expect(found.some((m) => m.includes("docs/plan.md"))).toBe(false);
    expect(found).toContainEqual(
      expect.stringContaining("9 - docs/backlog.md is missing"),
    );
  });

  it("is clean when the three renderings are current", () => {
    const s = state();
    const files = new Map<string, string>([
      ["docs/plan-register.md", renderRegister(s)],
      ["docs/plan.md", renderPlan(s)],
      ["docs/backlog.md", renderBacklog(s)],
    ]);
    expect(
      checkRepository(s, "/nonexistent", (p) => files.get(p) ?? null),
    ).toEqual([]);
  });
});

/** Node P5-N100, criterion 1: the four plain words a node's row and
 * panel show for where its verification stands. */
describe("verificationStatusOf", () => {
  function withCheck(checkPartial: Partial<Node> = {}): State {
    const s = state();
    s.nodes[2]!.stage = "verifying"; // P1-N003, parent P1-N001
    s.nodes.push(
      node({
        id: "P1-N009",
        title: "Verification of the second part",
        stage: "specified",
        parent: "P1-N003",
        kind: "check",
        ...checkPartial,
      }),
    );
    return s;
  }

  function statusOf(
    s: State,
    nodeId = "P1-N003",
  ): ReturnType<typeof verificationStatusOf> {
    const byId = nodesById(s);
    return verificationStatusOf(byId.get(nodeId)!, s, byId, openTaskByNode(s));
  }

  it("answers null for a node that has never reached verifying", () => {
    const s = state();
    expect(statusOf(s, "P1-N001")).toBeNull();
  });

  it("answers waiting when the check child offers verify with no task open yet", () => {
    expect(statusOf(withCheck())).toBe("waiting");
  });

  it("answers reviewing when a verify task is open on the check child", () => {
    const s = withCheck({ stage: "executing" });
    s.tasks.push(
      task({ id: "T001", node: "P1-N009", step: "verify", status: "open" }),
    );
    expect(statusOf(s)).toBe("reviewing");
  });

  it("answers failed when the check child's latest verify task closed blocked", () => {
    const s = withCheck({
      stage: "executing",
      hold: { kind: "blocked", reason: "verification failed" },
    });
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N009",
        step: "verify",
        status: "blocked",
      }),
    );
    expect(statusOf(s)).toBe("failed");
  });

  it("answers passed when the check child's latest verify task closed closed", () => {
    const s = withCheck({ stage: "done", done: "2026-11-02" });
    s.tasks.push(
      task({ id: "T001", node: "P1-N009", step: "verify", status: "closed" }),
    );
    expect(statusOf(s)).toBe("passed");
  });

  it("answers reviewing over a stale closed task once a later verify task is open (a rework's second round)", () => {
    const s = withCheck({ stage: "executing" });
    s.tasks.push(
      task({
        id: "T001",
        node: "P1-N009",
        step: "verify",
        status: "blocked",
        opened: "2026-11-01T00:00:00Z",
        closed: "2026-11-01T01:00:00Z",
      }),
      task({
        id: "T002",
        node: "P1-N009",
        step: "verify",
        status: "open",
        opened: "2026-11-02T00:00:00Z",
      }),
    );
    expect(statusOf(s)).toBe("reviewing");
  });
});

describe("formatState", () => {
  it("round-trips through JSON in the canonical format", () => {
    const s = state();
    expect(JSON.parse(formatState(s))).toEqual(s);
    expect(formatState(s).endsWith("\n")).toBe(true);
  });
});
