import { describe, expect, it } from "vitest";

import { toolRunClosedLine, toolRunLine } from "../src/toolRun/ledger.js";
import {
  ensureToolRun,
  readToolRunStatus,
  type EnsureToolRunDeps,
} from "../src/toolRun/run.js";
import { FakeToolRun } from "./support/view.js";

/**
 * `ensureToolRun`, the one module every tool point calls (P6-N007,
 * child A2; docs/specs/p6-n007-tool-points-in-the-service.md, Criteria
 * of child A2): idempotent against a retried call on the same key —
 * criteria 4, 8 and 10 — and the open line survives a refused close
 * (D612, criterion 8).
 */

const NODE = "P1-N002";
const SUBJECT_COMMIT = "a".repeat(40);

function deps(
  toolRun: FakeToolRun,
  journal: { text: string },
  now: () => Date = () => new Date("2026-12-07T10:00:00Z"),
): EnsureToolRunDeps {
  return {
    dispatch: toolRun,
    read: toolRun,
    readJournal: async () => journal.text,
    appendJournalLine: async (_message, buildLine) => {
      journal.text += (journal.text === "" ? "" : "\n") + buildLine() + "\n";
    },
    now,
  };
}

function baseInput() {
  return {
    owner: "majodali",
    repo: "project-orchestrator-service",
    workflowFile: "ci.yml",
    node: NODE,
    task: "T200",
    point: "beforeClose" as const,
    subjectCommit: SUBJECT_COMMIT,
    dispatchedRef: "main",
    attributes: {
      project: "majodali/project-orchestrator",
      node: NODE,
      title: "A node",
      stage: "executing",
      repository: "majodali/project-orchestrator-service",
      task: "T200",
      step: "execute",
      pullRequest: "majodali/project-orchestrator-service#10",
      pullRequestNumber: 10,
      fence: null,
      acceptanceCheck: null,
    },
  };
}

describe("ensureToolRun", () => {
  it("dispatches once, writes the open line, then the closed line on a pass", async () => {
    const toolRun = new FakeToolRun();
    const journal = { text: "" };
    const outcome = await ensureToolRun(deps(toolRun, journal), baseInput());
    expect(outcome).toEqual({
      kind: "passed",
      workflow: "ci.yml",
      runUrl:
        "https://github.com/majodali/project-orchestrator-service/actions/runs/1",
    });
    expect(toolRun.dispatches).toHaveLength(1);
    expect(toolRun.dispatches[0]).toMatchObject({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "ci.yml",
      ref: "main",
    });
    expect(toolRun.reads).toHaveLength(1);
    expect(journal.text).toContain('"event":"tool-run"');
    expect(journal.text).toContain('"event":"tool-run-closed"');
  });

  it("refuses nothing by itself: a failure is answered, not thrown", async () => {
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
      conclusion: "failure",
    });
    const journal = { text: "" };
    const outcome = await ensureToolRun(deps(toolRun, journal), baseInput());
    expect(outcome).toEqual({
      kind: "failed",
      workflow: "ci.yml",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
      conclusion: "failure",
    });
    expect(journal.text).toContain('"verdict":"failed"');
  });

  it("answers pending with no verdict yet, writing no closed line", async () => {
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending" });
    const journal = { text: "" };
    const outcome = await ensureToolRun(deps(toolRun, journal), baseInput());
    expect(outcome).toEqual({ kind: "pending", workflow: "ci.yml" });
    expect(journal.text).toContain('"event":"tool-run"');
    expect(journal.text).not.toContain("tool-run-closed");
  });

  it("a second call on the same key dispatches nothing, re-reading the open line (criterion 8)", async () => {
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending" });
    const journal = { text: "" };
    await ensureToolRun(deps(toolRun, journal), baseInput());
    expect(toolRun.dispatches).toHaveLength(1);

    toolRun.verdicts.delete("ci.yml"); // now ready, answers passed
    const outcome = await ensureToolRun(deps(toolRun, journal), baseInput());
    expect(outcome).toEqual({
      kind: "passed",
      workflow: "ci.yml",
      runUrl:
        "https://github.com/majodali/project-orchestrator-service/actions/runs/1",
    });
    expect(toolRun.dispatches).toHaveLength(1); // still just the one
    expect(toolRun.reads).toHaveLength(2);
  });

  it("a recorded failure refuses with no new dispatch or read (criterion 10)", async () => {
    const toolRun2 = new FakeToolRun();
    const journal2 = { text: "" };
    const input = baseInput();
    // First call dispatches and the run fails.
    toolRun2.setVerdict("ci.yml", {
      state: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/9",
      conclusion: "failure",
    });
    await ensureToolRun(deps(toolRun2, journal2), input);
    expect(toolRun2.dispatches).toHaveLength(1);
    expect(toolRun2.reads).toHaveLength(1);

    // A second attempt on the same subject commit: the journal
    // already carries the closed failure, so no GitHub call at all.
    const outcome = await ensureToolRun(deps(toolRun2, journal2), input);
    expect(outcome).toEqual({
      kind: "failed",
      workflow: "ci.yml",
      runUrl: "https://github.com/majodali/x/actions/runs/9",
      conclusion: "failure",
    });
    expect(toolRun2.dispatches).toHaveLength(1);
    expect(toolRun2.reads).toHaveLength(1);
  });

  it("the open line is written before the verdict is known, surviving even when the caller never asks again (D612)", async () => {
    const toolRun = new FakeToolRun();
    toolRun.setVerdict("ci.yml", { state: "pending" });
    const journal = { text: "" };
    await ensureToolRun(deps(toolRun, journal), baseInput());
    // Nothing further happens in this test: the open line is already
    // committed to `journal`, independent of whatever the caller
    // (task_close) goes on to do with the pending outcome.
    expect(journal.text).toContain('"event":"tool-run"');
  });

  it("a different subject commit on the same node and workflow starts its own run", async () => {
    const toolRun = new FakeToolRun();
    const journal = { text: "" };
    await ensureToolRun(deps(toolRun, journal), baseInput());
    await ensureToolRun(deps(toolRun, journal), {
      ...baseInput(),
      subjectCommit: "b".repeat(40),
    });
    expect(toolRun.dispatches).toHaveLength(2);
  });
});

describe("readToolRunStatus", () => {
  it("answers not-started when nothing was ever dispatched", () => {
    const status = readToolRunStatus(
      "",
      NODE,
      "beforeClose",
      "ci.yml",
      SUBJECT_COMMIT,
    );
    expect(status).toEqual({ workflow: "ci.yml", verdict: "not-started" });
  });

  it("answers pending for an open, unclosed line", () => {
    const identifier = `${NODE}:beforeClose:ci.yml@${SUBJECT_COMMIT.slice(0, 12)}`;
    const text = toolRunLine({
      ts: "2026-12-07T10:00:00Z",
      node: NODE,
      task: "T200",
      point: "beforeClose",
      workflow: "ci.yml",
      dispatchedRef: "main",
      refHeadSha: "f".repeat(40),
      subjectCommit: SUBJECT_COMMIT,
      identifier,
    });
    const status = readToolRunStatus(
      text,
      NODE,
      "beforeClose",
      "ci.yml",
      SUBJECT_COMMIT,
    );
    expect(status).toEqual({ workflow: "ci.yml", verdict: "pending" });
  });

  it("answers the recorded verdict for a closed line, never dispatching", () => {
    const identifier = `${NODE}:beforeClose:ci.yml@${SUBJECT_COMMIT.slice(0, 12)}`;
    const text = toolRunClosedLine({
      ts: "2026-12-07T10:00:05Z",
      identifier,
      verdict: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
      conclusion: "failure",
    });
    const status = readToolRunStatus(
      text,
      NODE,
      "beforeClose",
      "ci.yml",
      SUBJECT_COMMIT,
    );
    expect(status).toEqual({
      workflow: "ci.yml",
      verdict: "failed",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
      conclusion: "failure",
    });
  });
});
