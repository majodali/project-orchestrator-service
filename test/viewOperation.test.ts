import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { RerunFailedRun } from "../src/planRegister/rerunFailedRun.js";
import { RerunFailedRunError } from "../src/planRegister/rerunFailedRun.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The operations allowlist (node P2-N234; the specification of
 * p2-n223-aws-operations.md, criteria 10-12): `POST
 * /view/<owner>/<repo>/node/<id>/operation` starts `rerun-failed-run`,
 * the allowlist's only member in this slice, through the App, and
 * writes one `operation-started` journal event — never a write of
 * orchestration/state.json.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

class FakeRerunFailedRun implements RerunFailedRun {
  readonly calls: Array<{ owner: string; repo: string; runId: string }> = [];
  status = 201;
  failWith: Error | undefined;

  async rerun(
    owner: string,
    repo: string,
    runId: string,
  ): Promise<{ status: number }> {
    this.calls.push({ owner, repo, runId });
    if (this.failWith) throw this.failWith;
    return { status: this.status };
  }
}

function repo(): FakeRepository {
  const r = new FakeRepository();
  r.heads.set("main", SHA_A);
  r.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return r;
}

function appOver(fake: FakeRerunFailedRun) {
  const r = repo();
  const store = new StateStore({ reader: r, writer: r, now: () => NOW });
  return createApp({
    view: {
      reader: r,
      store,
      now: () => NOW,
      rerunFailedRun: () => fake,
    },
  });
}

function operationPath(owner: string, repo: string, id: string): string {
  return `/view/${owner}/${repo}/node/${id}/operation`;
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  body: Record<string, string>,
): Promise<{
  res: Response;
  operation?: { started: boolean; message: string };
}> {
  const res = await app.request(path, {
    method: "POST",
    headers: {
      Cookie: validCookie(),
      "Content-Type": "application/x-www-form-urlencoded",
      // The view's own script marks its fetch this way (node P5-N087,
      // ./appScript.ts); every test here is standing in for that
      // script, not a plain form submission, so it carries the same
      // header.
      Accept: "application/json",
    },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    operation?: { started: boolean; message: string };
  };
  return { res, operation: data.operation };
}

describe("POST /view/<owner>/<repo>/node/<id>/operation", () => {
  it("starts rerun-failed-run through the App and records one operation-started journal event, writing no state", async () => {
    const fake = new FakeRerunFailedRun();
    const app = appOver(fake);
    const { res, operation } = await post(
      app,
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "rerun-failed-run", runId: "47214781659" },
    );
    expect(res.status).toBe(200);
    expect(operation?.started).toBe(true);
    expect(operation?.message).toContain("47214781659");
    expect(fake.calls).toEqual([
      { owner: OWNER, repo: REPO, runId: "47214781659" },
    ]);
  });

  it("refuses a name outside the allowlist, naming why, and calls nothing", async () => {
    const fake = new FakeRerunFailedRun();
    const { res, operation } = await post(
      appOver(fake),
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "delete-everything", runId: "1" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("not an operation this view offers");
    expect(fake.calls).toEqual([]);
  });

  it("refuses a missing or non-numeric runId", async () => {
    const fake = new FakeRerunFailedRun();
    const app = appOver(fake);
    const { res, operation } = await post(
      app,
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "rerun-failed-run", runId: "not-a-number" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("numeric");
    expect(fake.calls).toEqual([]);
  });

  it("reruns on the run's own repository when the form names one other than the view's project (node P2-N234 rework)", async () => {
    const fake = new FakeRerunFailedRun();
    const app = appOver(fake);
    const { res, operation } = await post(
      app,
      operationPath(OWNER, REPO, "P1-N006"),
      {
        operation: "rerun-failed-run",
        runId: "47214781659",
        repository: "majodali/project-orchestrator-service",
      },
    );
    expect(res.status).toBe(200);
    expect(operation?.started).toBe(true);
    expect(fake.calls).toEqual([
      {
        owner: "majodali",
        repo: "project-orchestrator-service",
        runId: "47214781659",
      },
    ]);
  });

  it("falls back to the view's own project when the form carries no repository", async () => {
    const fake = new FakeRerunFailedRun();
    const app = appOver(fake);
    await post(app, operationPath(OWNER, REPO, "P1-N006"), {
      operation: "rerun-failed-run",
      runId: "1",
    });
    expect(fake.calls).toEqual([{ owner: OWNER, repo: REPO, runId: "1" }]);
  });

  it("refuses a malformed repository field, naming why, and calls nothing", async () => {
    const fake = new FakeRerunFailedRun();
    const { res, operation } = await post(
      appOver(fake),
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "rerun-failed-run", runId: "1", repository: "not-a-repo" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("repository");
    expect(fake.calls).toEqual([]);
  });

  it("refuses a project outside the deployment's list", async () => {
    const fake = new FakeRerunFailedRun();
    const { res } = await post(
      appOver(fake),
      operationPath("someone-else", "other-repo", "P1-N006"),
      { operation: "rerun-failed-run", runId: "1" },
    );
    expect(res.status).toBe(404);
    expect(fake.calls).toEqual([]);
  });

  it("names the App's own failure and commits nothing, never throwing", async () => {
    const fake = new FakeRerunFailedRun();
    fake.failWith = new RerunFailedRunError(
      "could not rerun failed jobs of run 1 on majodali/project-orchestrator",
      404,
      "",
    );
    const { res, operation } = await post(
      appOver(fake),
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "rerun-failed-run", runId: "1" },
    );
    expect(res.status).toBe(200);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("could not rerun failed jobs");
  });

  it("accepts only POST", async () => {
    const app = appOver(new FakeRerunFailedRun());
    const res = await app.request(operationPath(OWNER, REPO, "P1-N006"), {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(405);
  });

  it("refuses a request with no view cookie", async () => {
    const app = appOver(new FakeRerunFailedRun());
    const res = await app.request(operationPath(OWNER, REPO, "P1-N006"), {
      method: "POST",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/view/sign-in");
  });

  it("refuses a POST the browser marks cross-site", async () => {
    const app = appOver(new FakeRerunFailedRun());
    const res = await app.request(operationPath(OWNER, REPO, "P1-N006"), {
      method: "POST",
      headers: {
        Cookie: validCookie(),
        "Sec-Fetch-Site": "cross-site",
        Origin: "http://evil.example",
      },
    });
    expect(res.status).toBe(403);
  });
});

/**
 * A plain form submission — the page's script not yet attached its
 * delegated submit listener, or running with no script at all (D223)
 * — carries no `Accept: application/json` (node P5-N087). Answering
 * JSON there, as every write route did before this node, becomes the
 * whole page: the incident this node answers. These post with no
 * `Accept` header at all, the same as a browser's own form submission.
 */
describe("the operation route's answer to a plain form submission (no Accept: application/json)", () => {
  async function postPlain(
    app: ReturnType<typeof createApp>,
    path: string,
    body: Record<string, string>,
  ): Promise<Response> {
    return app.request(path, {
      method: "POST",
      headers: {
        Cookie: validCookie(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(body).toString(),
    });
  }

  it("answers a readable page, not JSON, naming the started operation and a way back", async () => {
    const fake = new FakeRerunFailedRun();
    const res = await postPlain(
      appOver(fake),
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "rerun-failed-run", runId: "47214781659" },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("Restarting run 47214781659.");
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/node/P1-N006"`);
  });

  it("answers a readable page, not JSON, for a refused operation", async () => {
    const res = await postPlain(
      appOver(new FakeRerunFailedRun()),
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "delete-everything", runId: "1" },
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("not an operation this view offers");
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/node/P1-N006"`);
  });

  it("answers a readable page, not JSON, when the App's own call fails", async () => {
    const fake = new FakeRerunFailedRun();
    fake.failWith = new RerunFailedRunError(
      "could not rerun failed jobs of run 1 on majodali/project-orchestrator",
      404,
      "",
    );
    const res = await postPlain(
      appOver(fake),
      operationPath(OWNER, REPO, "P1-N006"),
      { operation: "rerun-failed-run", runId: "1" },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("could not rerun failed jobs");
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/node/P1-N006"`);
  });
});

describe("the journal line an accepted operation writes", () => {
  it("names the operation, the project, the node, the run, who started it and GitHub's status", async () => {
    const r = repo();
    const store = new StateStore({ reader: r, writer: r, now: () => NOW });
    const fake = new FakeRerunFailedRun();
    fake.status = 201;
    const app = createApp({
      view: { reader: r, store, now: () => NOW, rerunFailedRun: () => fake },
    });
    await post(app, operationPath(OWNER, REPO, "P1-N006"), {
      operation: "rerun-failed-run",
      runId: "555",
    });
    const [commit] = r.commits;
    expect(commit).toBeDefined();
    expect(commit!.files.has("orchestration/state.json")).toBe(false);
    const line = JSON.parse(commit!.files.get(journalPathFor(NOW))!.trim());
    expect(line).toMatchObject({
      event: "operation-started",
      operation: "rerun-failed-run",
      project: `${OWNER}/${REPO}`,
      node: "P1-N006",
      run: "555",
      session: "the owner, in the view",
      status: 201,
    });
  });

  it("names the view's own project, not the rerun's repository, when they differ (node P2-N234 rework)", async () => {
    const r = repo();
    const store = new StateStore({ reader: r, writer: r, now: () => NOW });
    const fake = new FakeRerunFailedRun();
    const app = createApp({
      view: { reader: r, store, now: () => NOW, rerunFailedRun: () => fake },
    });
    await post(app, operationPath(OWNER, REPO, "P1-N006"), {
      operation: "rerun-failed-run",
      runId: "555",
      repository: "majodali/project-orchestrator-service",
    });
    const [commit] = r.commits;
    const line = JSON.parse(commit!.files.get(journalPathFor(NOW))!.trim());
    expect(line).toMatchObject({
      project: `${OWNER}/${REPO}`,
      run: "555",
    });
  });
});
