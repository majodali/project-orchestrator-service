import { describe, expect, it, vi } from "vitest";

import { maybeSeedHeartbeat } from "../src/fire/heartbeatSeed.js";
import { HEARTBEAT_STALE_AFTER_SECONDS } from "../src/fire/heartbeatConsumer.js";
import type { HeartbeatMessageBody } from "../src/fire/heartbeatQueue.js";

/**
 * The heartbeat's own re-seed from the write path (node P2-N293,
 * specification §5, criterion 5): a write re-seeds the heartbeat when
 * its last recorded tick is absent or older than two intervals, and
 * never fails on a broken read.
 */

const NOW = new Date("2026-12-14T22:00:00.000Z");

class FakeQueue {
  sent: HeartbeatMessageBody[] = [];
  sendResult = true;

  async send(body: HeartbeatMessageBody): Promise<boolean> {
    this.sent.push(body);
    return this.sendResult;
  }
}

class FakeRecordStore {
  constructor(
    private readonly record: { at: string } | null,
    private readonly error?: Error,
  ) {}

  async read(): Promise<{ at: string } | null> {
    if (this.error) throw this.error;
    return this.record;
  }

  async write(): Promise<void> {
    throw new Error("not used by the seed path");
  }
}

describe("maybeSeedHeartbeat", () => {
  it("sends nothing when the last tick is still fresh", async () => {
    const queue = new FakeQueue();
    const recordStore = new FakeRecordStore({
      at: new Date(NOW.getTime() - 60_000).toISOString(),
    });
    const sent = await maybeSeedHeartbeat(
      "majodali",
      "project-orchestrator",
      { queue, recordStore },
      () => NOW,
    );
    expect(sent).toBe(false);
    expect(queue.sent).toHaveLength(0);
  });

  it("sends when the last tick is older than two intervals", async () => {
    const queue = new FakeQueue();
    const staleAt = new Date(
      NOW.getTime() - (HEARTBEAT_STALE_AFTER_SECONDS + 1) * 1000,
    ).toISOString();
    const recordStore = new FakeRecordStore({ at: staleAt });
    const sent = await maybeSeedHeartbeat(
      "majodali",
      "project-orchestrator",
      { queue, recordStore },
      () => NOW,
    );
    expect(sent).toBe(true);
    expect(queue.sent).toEqual([
      { kind: "heartbeat", owner: "majodali", repo: "project-orchestrator" },
    ]);
  });

  it("sends when there is no record at all", async () => {
    const queue = new FakeQueue();
    const recordStore = new FakeRecordStore(null);
    const sent = await maybeSeedHeartbeat(
      "majodali",
      "project-orchestrator",
      { queue, recordStore },
      () => NOW,
    );
    expect(sent).toBe(true);
    expect(queue.sent).toHaveLength(1);
  });

  it("a failing read does not fail the write: logged and treated as absent, so it still sends", async () => {
    const logged: unknown[][] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logged.push(args);
    });
    const queue = new FakeQueue();
    const recordStore = new FakeRecordStore(null, new Error("S3 is down"));
    const sent = await maybeSeedHeartbeat(
      "majodali",
      "project-orchestrator",
      { queue, recordStore },
      () => NOW,
    );
    logSpy.mockRestore();
    expect(sent).toBe(true);
    expect(
      logged.some((args) => String(args[0]).includes("heartbeat-seed-read")),
    ).toBe(true);
  });

  it("right at the boundary (exactly two intervals old) counts as stale and sends", async () => {
    const queue = new FakeQueue();
    const boundaryAt = new Date(
      NOW.getTime() - HEARTBEAT_STALE_AFTER_SECONDS * 1000,
    ).toISOString();
    const recordStore = new FakeRecordStore({ at: boundaryAt });
    const sent = await maybeSeedHeartbeat(
      "majodali",
      "project-orchestrator",
      { queue, recordStore },
      () => NOW,
    );
    expect(sent).toBe(true);
  });
});
