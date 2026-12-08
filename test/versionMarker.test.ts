import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  defaultMarkerOrigin,
  getDefaultVersionMarker,
  resetDefaultVersionMarkerForTests,
} from "../src/marker/default.js";
import { s3Origin } from "../src/marker/s3Marker.js";
import { StateStore } from "../src/model/store.js";
import { FakeRepository, FakeVersionMarker, NOW } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * The version marker (node P2-N025, C3; the specification of P2-N025,
 * "C3 — the view off GitHub"): written by `StateStore` in the same
 * act as a commit, best-effort, and the production wiring that
 * builds one over a configured bucket or answers `undefined` when
 * none is configured.
 */

describe("s3Origin", () => {
  it("is the virtual-hosted-style host a presigned URL for the bucket is served from", () => {
    expect(s3Origin("my-bucket", "us-west-2")).toBe(
      "https://my-bucket.s3.us-west-2.amazonaws.com",
    );
  });
});

describe("getDefaultVersionMarker and defaultMarkerOrigin", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    resetDefaultVersionMarkerForTests();
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    resetDefaultVersionMarkerForTests();
  });

  it("answers undefined, both the marker and its origin, when STATE_BUCKET_NAME is unset — a deployment from before this node", () => {
    delete process.env.STATE_BUCKET_NAME;
    expect(getDefaultVersionMarker()).toBeUndefined();
    expect(defaultMarkerOrigin()).toBeUndefined();
  });

  it("builds a marker and names its origin once STATE_BUCKET_NAME is set, defaulting the region to us-east-1", () => {
    process.env.STATE_BUCKET_NAME = "plan-state-bucket";
    delete process.env.AWS_REGION;
    expect(getDefaultVersionMarker()).toBeDefined();
    expect(defaultMarkerOrigin()).toBe(
      "https://plan-state-bucket.s3.us-east-1.amazonaws.com",
    );
  });

  it("reads AWS_REGION when set", () => {
    process.env.STATE_BUCKET_NAME = "plan-state-bucket";
    process.env.AWS_REGION = "eu-west-1";
    expect(defaultMarkerOrigin()).toBe(
      "https://plan-state-bucket.s3.eu-west-1.amazonaws.com",
    );
  });

  it("caches the same instance for the same bucket, and rebuilds only when the bucket name changes", () => {
    process.env.STATE_BUCKET_NAME = "bucket-one";
    const first = getDefaultVersionMarker();
    const again = getDefaultVersionMarker();
    expect(again).toBe(first);

    process.env.STATE_BUCKET_NAME = "bucket-two";
    const second = getDefaultVersionMarker();
    expect(second).not.toBe(first);
  });
});

const PROJECT = "majodali/project-orchestrator";
const SERVICE_REPO = "majodali/project-orchestrator-service";

function baseState() {
  return {
    schema: 0,
    project: PROJECT,
    nodes: [
      node({
        id: "P2-N001",
        title: "A node that offers execute",
        stage: "specified",
        repository: SERVICE_REPO,
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoWithState() {
  const repo = new FakeRepository();
  repo.heads.set("main", "a".repeat(40));
  repo.setFile(
    "a".repeat(40),
    "orchestration/state.json",
    stateJson(baseState()),
  );
  return repo;
}

describe("StateStore writes the version marker after a commit (criterion 7)", () => {
  it("writes the new commit's SHA, in the same act as a write, to the repository and project the commit was made for", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(marker.writes).toHaveLength(1);
    const written = marker.writes[0]!;
    expect(written.owner).toBe(repo.owner);
    expect(written.repo).toBe(repo.repo);
    expect(written.data.sha).toBe(result.sha);
    expect(written.data.serviceSha).toBe(result.sha);
    expect(written.data.writtenAt).toBe(NOW.toISOString());
  });

  it("writes the marker for a journal-only appendJournalLine commit too: the branch head still moved", async () => {
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });

    const result = await store.appendJournalLine("a journal-only write", () =>
      JSON.stringify({ event: "fired" }),
    );

    expect(marker.writes).toHaveLength(1);
    expect(marker.writes[0]!.data.sha).toBe(result.sha);
  });

  it("never throws, and still returns the commit, when the marker write fails", async () => {
    // Node P2-N266 (criteria 1 and 3) changed this failure's own
    // record: a structured `service-error` line on `console.log`
    // rather than free text on `console.error`, and one more commit
    // — the journal line that error appends alongside it (never a
    // second `state.json` write).
    const repo = repoWithState();
    const marker = new FakeVersionMarker();
    marker.failNextWrite = "S3 is unavailable";
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });
    const logged: unknown[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(result.sha).not.toBe("a".repeat(40));
    expect(repo.commits).toHaveLength(2);
    expect(logged).toContainEqual(
      expect.objectContaining({ event: "service-error", step: "marker" }),
    );
    logSpy.mockRestore();
  });

  it("writes nothing, and does not fail, when no marker is configured", async () => {
    const repo = repoWithState();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });

    const result = await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect(result.sha).toBeDefined();
  });
});
