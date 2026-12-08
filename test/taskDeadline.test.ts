import { describe, expect, it } from "vitest";

import {
  TASK_TIME_LIMIT_HOURS,
  taskDeadline,
  tasksPastDeadline,
} from "../src/model/taskDeadline.js";
import {
  DISABLED_TASK_LIVENESS_SETTINGS,
  type TaskLivenessSettings,
} from "../src/model/taskLiveness.js";
import type { State } from "../src/model/schema.js";
import { node, sampleState, task } from "./support/states.js";

/**
 * P2-N271: the one deadline function `task_next` and
 * `task_check_quiet` both use, so the two quiet paths never disagree
 * about which tasks are stale (specification §5).
 */

const ENABLED: TaskLivenessSettings = {
  enabled: true,
  defaultEstimateMinutes: 30,
  estimateFactor: 2,
  minQuietMinutes: 20,
  etaGraceMinutes: 10,
  minReportMinutes: 5,
};

const NO_WRITES = new Map<string, string>();

describe("taskDeadline", () => {
  it("is null for a task that is not open", () => {
    const t = task({ id: "T001", node: "P1-N001", status: "closed" });
    expect(taskDeadline(t, undefined, NO_WRITES, ENABLED)).toBeNull();
  });

  it("is null for an open task with no opened clock (an imported task)", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: null,
    });
    expect(taskDeadline(t, undefined, NO_WRITES, ENABLED)).toBeNull();
  });

  it("disabled: the deadline is the 24-hour cap, and nothing else is taken", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: "2026-10-30T00:00:00Z",
    });
    const d = taskDeadline(
      t,
      undefined,
      NO_WRITES,
      DISABLED_TASK_LIVENESS_SETTINGS,
    );
    expect(d).toMatchObject({
      task: "T001",
      from: "cap",
      at: "2026-10-31T00:00:00Z",
    });
  });

  it("enabled, no estimate: the window is the default estimate times the factor", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: "2026-10-30T00:00:00Z",
    });
    const n = node({ id: "P1-N001", title: "A node" });
    const d = taskDeadline(t, n, NO_WRITES, ENABLED)!;
    // defaultEstimateMinutes 30 * factor 2 = 60.
    expect(d.estimateFrom).toBe("default");
    expect(d.estimateMinutes).toBe(30);
    expect(d.windowMinutes).toBe(60);
    expect(d.from).toBe("window");
    expect(d.at).toBe("2026-10-30T01:00:00Z");
    expect(d.lastActivityFrom).toBe("opened");
  });

  it("enabled, execute step with an estimate: the window comes from the node, floored at minQuietMinutes", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      step: "execute",
      opened: "2026-10-30T00:00:00Z",
    });
    const n = node({ id: "P1-N001", title: "A node", estimateMinutes: 5 });
    const d = taskDeadline(t, n, NO_WRITES, ENABLED)!;
    // 5 * 2 = 10, floored at minQuietMinutes 20.
    expect(d.estimateFrom).toBe("node");
    expect(d.estimateMinutes).toBe(5);
    expect(d.windowMinutes).toBe(20);
    expect(d.at).toBe("2026-10-30T00:20:00Z");
  });

  it("ignores the node's estimate on a non-execute step", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      step: "plan",
      opened: "2026-10-30T00:00:00Z",
    });
    const n = node({ id: "P1-N001", title: "A node", estimateMinutes: 5 });
    const d = taskDeadline(t, n, NO_WRITES, ENABLED)!;
    expect(d.estimateFrom).toBe("default");
    expect(d.estimateMinutes).toBe(30);
  });

  it("last activity: the latest of opened, the journal's last write, and the last report", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: "2026-10-30T00:00:00Z",
      lastUpdate: {
        at: "2026-10-30T00:30:00Z",
        note: "Working on it.",
        etaAt: null,
      },
    });
    const n = node({ id: "P1-N001", title: "A node" });
    const lastWriteByTask = new Map([["T001", "2026-10-30T00:10:00Z"]]);
    const d = taskDeadline(t, n, lastWriteByTask, ENABLED)!;
    expect(d.lastActivityFrom).toBe("report");
    expect(d.lastActivity).toBe("2026-10-30T00:30:00Z");
    expect(d.at).toBe("2026-10-30T01:30:00Z");
  });

  it("an ETA past the window's own end moves the deadline, from: eta", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: "2026-10-30T00:00:00Z",
      lastUpdate: {
        at: "2026-10-30T00:00:00Z",
        note: "Still going.",
        etaAt: "2026-10-30T02:00:00Z",
      },
    });
    const n = node({ id: "P1-N001", title: "A node" });
    const d = taskDeadline(t, n, NO_WRITES, ENABLED)!;
    // The window alone would end at 01:00; the ETA (02:00) plus the
    // 10-minute grace (02:10) is later, so it wins.
    expect(d.from).toBe("eta");
    expect(d.at).toBe("2026-10-30T02:10:00Z");
  });

  it("an ETA earlier than the window's own end moves nothing", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: "2026-10-30T00:00:00Z",
      lastUpdate: {
        at: "2026-10-30T00:00:00Z",
        note: "Almost done.",
        etaAt: "2026-10-30T00:05:00Z",
      },
    });
    const n = node({ id: "P1-N001", title: "A node" });
    const d = taskDeadline(t, n, NO_WRITES, ENABLED)!;
    expect(d.from).toBe("window");
    expect(d.at).toBe("2026-10-30T01:00:00Z");
  });

  it("D653: the cap wins over an ETA that would push the task past 24 hours", () => {
    const t = task({
      id: "T001",
      node: "P1-N001",
      status: "open",
      opened: "2026-10-30T00:00:00Z",
      lastUpdate: {
        at: "2026-10-30T00:00:00Z",
        note: "This will take a while.",
        etaAt: "2026-10-30T23:55:00Z",
      },
    });
    const n = node({ id: "P1-N001", title: "A node" });
    const d = taskDeadline(t, n, NO_WRITES, ENABLED)!;
    expect(d.from).toBe("cap");
    expect(d.at).toBe(
      new Date(
        new Date(t.opened!).getTime() + TASK_TIME_LIMIT_HOURS * 3_600_000,
      )
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z"),
    );
  });
});

describe("tasksPastDeadline", () => {
  it("answers only the open tasks whose deadline has passed", () => {
    const state: State = {
      ...sampleState(),
      nodes: [node({ id: "P1-N001", title: "A node", estimateMinutes: 5 })],
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          status: "open",
          step: "execute",
          opened: "2026-10-30T00:00:00Z",
        }),
        task({
          id: "T002",
          node: "P1-N001",
          status: "open",
          step: "execute",
          opened: "2026-10-30T00:58:00Z",
        }),
        task({ id: "T003", node: "P1-N001", status: "closed" }),
      ],
      decisions: [],
    };
    // T001 opened 60 minutes ago with a 20-minute window: past due.
    // T002 opened 2 minutes ago: not due yet. T003 is not open.
    const now = new Date("2026-10-30T01:00:00Z");
    const due = tasksPastDeadline(state, now, NO_WRITES, ENABLED);
    expect(due.map((d) => d.task)).toEqual(["T001"]);
  });
});
