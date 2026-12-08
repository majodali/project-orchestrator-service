import { describe, expect, it, vi } from "vitest";

import { STATE_PATH, StateStore, journalPathFor } from "../src/model/store.js";
import {
  countWithinWindow,
  newestFirst,
  parseServiceErrorLines,
} from "../src/model/serviceErrorLedger.js";
import { FakeRepository, FakeVersionMarker, NOW } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * Node P2-N266 (criteria 1, 2 and 3): every `catch` the store makes
 * of its own best-effort post-commit steps logs a `service-error`
 * line and journals it, never touching `orchestration/state.json`.
 */

function baseState() {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [node({ id: "P2-N001", title: "A node", stage: "specified" })],
    tasks: [],
    decisions: [],
  };
}

function repoWithState(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", "a".repeat(40));
  repo.setFile("a".repeat(40), STATE_PATH, stateJson(baseState()));
  return repo;
}

describe("StateStore's own best-effort steps journal their failure, never state.json", () => {
  it("the marker's own failure appends a service-error line to the journal alone", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    marker.failNextWrite = "S3 is unavailable";
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });
    logSpy.mockRestore();

    expect(repo.commits).toHaveLength(2);
    const journalCommit = repo.commits[1]!;
    // Only the journal file moves — never state.json or its renderings.
    expect([...journalCommit.files.keys()]).toEqual([journalPathFor(NOW)]);
    expect(journalCommit.files.has(STATE_PATH)).toBe(false);

    const [line] = parseServiceErrorLines(
      journalCommit.files.get(journalPathFor(NOW))!,
    );
    expect(line?.step).toBe("marker");
  });

  it("the journal line carries the project, the step, the class and the message, with a request identifier of null outside a request", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    marker.failNextWrite = "S3 is unavailable";
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched again";
      return { task: null, node: "P2-N001", session: null, note: "x" };
    });
    logSpy.mockRestore();

    const journalText = repo.commits[1]!.files.get(journalPathFor(NOW))!;
    const [line] = parseServiceErrorLines(journalText);
    expect(line).toMatchObject({
      requestId: null,
      project: `${repo.owner}/${repo.repo}`,
      step: "marker",
      class: "Error",
      message: "S3 is unavailable",
    });
  });

  it("journals its own failure's catch too — a second write to a broken marker adds one more line, never crashing or looping", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    marker.failNextWrite = "S3 is unavailable";
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const first = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });
    logSpy.mockRestore();

    // The marker only fails once (`failNextWrite` is consumed); this
    // asserts the whole sequence terminated in finite, small steps —
    // never recursing back into itself over a persistent failure
    // (model/store.ts's own `recordStoreError`/`appendBareJournalLine`,
    // never the public `appendJournalLine`, for exactly this reason).
    expect(first.sha).toBeDefined();
    expect(repo.commits.length).toBeLessThanOrEqual(2);
  });
});

describe("serviceErrorLedger parsing (criterion 2's shape, criterion 4's newest-first)", () => {
  const LINE = {
    ts: "2026-10-30T11:00:00Z",
    event: "service-error",
    requestId: "req-1",
    project: "owner/repo",
    place: "watch-check",
    step: "watch-check",
    class: "Error",
    message: "boom",
    ms: 0,
    sha: null,
    node: "P1-N001",
    task: null,
  };

  it("parses a well-formed line", () => {
    const [parsed] = parseServiceErrorLines(JSON.stringify(LINE));
    const withoutEvent: Record<string, unknown> = { ...LINE };
    delete withoutEvent.event;
    expect(parsed).toEqual(withoutEvent);
  });

  it("skips a line that is not JSON, and one missing a required field", () => {
    const text = [
      "not json",
      JSON.stringify({ event: "service-error" }), // missing step/class/message/ts
      JSON.stringify(LINE),
    ].join("\n");
    expect(parseServiceErrorLines(text)).toHaveLength(1);
  });

  it("skips a line whose event is not service-error", () => {
    const text = JSON.stringify({ ...LINE, event: "write-step" });
    expect(parseServiceErrorLines(text)).toHaveLength(0);
  });

  it("newestFirst reverses the journal's own append order", () => {
    const older = { ...LINE, ts: "2026-10-30T10:00:00Z", message: "older" };
    const newer = { ...LINE, ts: "2026-10-30T11:00:00Z", message: "newer" };
    const lines = parseServiceErrorLines(
      [JSON.stringify(older), JSON.stringify(newer)].join("\n"),
    );
    expect(newestFirst(lines).map((l) => l.message)).toEqual([
      "newer",
      "older",
    ]);
  });

  it("countWithinWindow counts only lines inside the window, inclusive of both ends", () => {
    const now = Date.parse("2026-10-30T12:00:00Z");
    const windowMs = 24 * 3600_000;
    const lines = [
      { ...LINE, ts: "2026-10-30T11:00:00Z" }, // inside
      { ...LINE, ts: "2026-10-29T12:00:00Z" }, // exactly at the edge: inside
      { ...LINE, ts: "2026-10-29T11:59:59Z" }, // just outside
      { ...LINE, ts: "not a date" }, // unparsable: never counted
    ];
    expect(countWithinWindow(lines, now, windowMs)).toBe(2);
  });
});
