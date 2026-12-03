import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { sampleState, stateJson } from "./support/states.js";
import {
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
 * The three lines the view itself writes (P6-N011, child A): the live
 * page's focus post, the owner's attention estimate, and the owner's
 * mark that a merged pull request was reverted, and the measure
 * settings the live page reads.
 */

const ORIGINAL_ENV = { ...process.env };
const MEASURE_PATH = "orchestration/orchestrator.json";

function repoWith(state: State = sampleState()): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    view: {
      reader: repo,
      store,
      pullRequests: new FakePullRequests(),
      now: () => NOW,
    },
  });
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  fields: Record<string, string>,
) {
  const body = new URLSearchParams(fields).toString();
  const res = await app.request(path, {
    method: "POST",
    headers: {
      Cookie: validCookie(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const text = await res.text();
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { res, text, json };
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  const json = (await res.json()) as Record<string, unknown>;
  return { res, json };
}

function journalAtHead(repo: FakeRepository): Record<string, unknown>[] {
  const sha = repo.heads.get("main")!;
  const text = repo.files.get(sha)!.get(journalPathFor(NOW)) ?? "";
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("GET /view/:owner/:repo/api/measure", () => {
  it("answers no post path when the measure section is off (the default)", async () => {
    const { res, json } = await get(
      appOver(repoWith()),
      `/view/${OWNER}/${REPO}/api/measure`,
    );
    expect(res.status).toBe(200);
    expect(json.focusPostPath).toBeNull();
  });

  it("answers the project's own focus path when the setting is on", async () => {
    const repo = repoWith();
    repo.setFile(
      SHA_A,
      MEASURE_PATH,
      JSON.stringify({
        measure: { focus: { enabled: true, bucketMinutes: 20 } },
      }),
    );
    const { json } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/api/measure`,
    );
    expect(json.focusPostPath).toBe(`/view/${OWNER}/${REPO}/focus`);
    expect(json.focusBucketMinutes).toBe(20);
  });
});

describe("POST /view/:owner/:repo/focus", () => {
  it("refuses, recording nothing, while the measure is off", async () => {
    const repo = repoWith();
    const { res, json } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/focus`,
      { seconds: "30" },
    );
    expect(res.status).toBe(403);
    expect(json!.recorded).toBe(false);
    expect(repo.commits).toHaveLength(0);
  });

  it("records the seconds, the project and the time, once enabled", async () => {
    const repo = repoWith();
    repo.setFile(
      SHA_A,
      MEASURE_PATH,
      JSON.stringify({
        measure: { focus: { enabled: true, bucketMinutes: 15, perDayCap: 40 } },
      }),
    );
    const { res, json } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/focus`,
      { seconds: "123" },
    );
    expect(res.status).toBe(200);
    expect(json!.sha).toBe(repo.heads.get("main"));
    const line = journalAtHead(repo).find((l) => l.event === "view-focus")!;
    expect(line).toMatchObject({
      project: `${OWNER}/${REPO}`,
      seconds: 123,
    });
  });

  it("refuses a post past twice the bucket, nothing committed", async () => {
    const repo = repoWith();
    repo.setFile(
      SHA_A,
      MEASURE_PATH,
      JSON.stringify({
        measure: { focus: { enabled: true, bucketMinutes: 1 } },
      }),
    );
    const { res, json } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/focus`,
      { seconds: "1000" },
    );
    expect(res.status).toBe(400);
    expect(json!.recorded).toBe(false);
    expect(repo.commits).toHaveLength(0);
  });

  it("answers capped, writing nothing, past the day's cap", async () => {
    const repo = repoWith();
    repo.setFile(
      SHA_A,
      MEASURE_PATH,
      JSON.stringify({
        measure: { focus: { enabled: true, bucketMinutes: 15, perDayCap: 1 } },
      }),
    );
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: NOW.toISOString(),
        event: "view-focus",
        project: `${OWNER}/${REPO}`,
        seconds: 10,
      }) + "\n",
    );
    const app = appOver(repo);
    const { res, json } = await post(app, `/view/${OWNER}/${REPO}/focus`, {
      seconds: "10",
    });
    expect(res.status).toBe(200);
    expect(json!.capped).toBe(true);
    expect(json!.recorded).toBe(false);
    expect(repo.commits).toHaveLength(0);
  });
});

describe("POST /view/:owner/:repo/node/:id/attention", () => {
  it("refuses while the node carries no run-started line yet, nothing committed", async () => {
    const repo = repoWith();
    const { res, text } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N004/attention`,
      { minutes: "30" },
    );
    expect(res.status).toBe(409);
    expect(text).toContain("no run-started line");
    expect(repo.commits).toHaveLength(0);
  });

  it("records the minutes, the node and the run's latest number", async () => {
    const repo = repoWith();
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        JSON.stringify({
          ts: "2026-10-01T00:00:00Z",
          event: "run-started",
          node: "P1-N004",
          number: 1,
          budget: { pullRequests: null, until: "2026-12-31" },
        }),
      ].join("\n") + "\n",
    );
    const { res, json } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N004/attention`,
      { minutes: "45" },
    );
    expect(res.status).toBe(200);
    expect(json!.node).toBe("P1-N004");
    const line = journalAtHead(repo).find((l) => l.event === "run-attention")!;
    expect(line).toMatchObject({ node: "P1-N004", number: 1, minutes: 45 });
  });

  it("refuses a non-positive or non-integer minutes, nothing committed", async () => {
    const repo = repoWith();
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-01T00:00:00Z",
        event: "run-started",
        node: "P1-N004",
        number: 1,
        budget: { pullRequests: null, until: "2026-12-31" },
      }) + "\n",
    );
    const app = appOver(repo);
    const zero = await post(
      app,
      `/view/${OWNER}/${REPO}/node/P1-N004/attention`,
      { minutes: "0" },
    );
    expect(zero.res.status).toBe(400);
    const fractional = await post(
      app,
      `/view/${OWNER}/${REPO}/node/P1-N004/attention`,
      { minutes: "1.5" },
    );
    expect(fractional.res.status).toBe(400);
    expect(repo.commits).toHaveLength(0);
  });
});

describe("POST /view/:owner/:repo/node/:id/reverted", () => {
  it("refuses a pull request no task of the node names, nothing committed", async () => {
    const repo = repoWith();
    const { res, text } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002/reverted`,
      { pr: "majodali/project-orchestrator-service#999" },
    );
    expect(res.status).toBe(400);
    expect(text).toContain("names no task");
    expect(repo.commits).toHaveLength(0);
  });

  it("marks the pull request the node's own task names", async () => {
    const repo = repoWith();
    const { res, json } = await post(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002/reverted`,
      { pr: "majodali/project-orchestrator-service#18" },
    );
    expect(res.status).toBe(200);
    expect(json!.node).toBe("P1-N002");
    const line = journalAtHead(repo).find((l) => l.event === "pr-reverted")!;
    expect(line).toMatchObject({
      node: "P1-N002",
      pr: "majodali/project-orchestrator-service#18",
    });
  });
});
