import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { FakeRepository, NOW, OWNER, REPO } from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * `POST /github/webhook`'s `deployment_review` handling (P5-N096
 * child A; D601 — the owner's chosen mechanism over the plan's
 * page-load read of GitHub's Actions API). Fixtures follow the shape
 * `octokit/webhooks`' own payload examples give for this event.
 */

const SECRET = "the webhook's own secret";
const RUN_ID = 47714296230;
const SHA = "a".repeat(40);

function sign(body: string): string {
  return (
    "sha256=" + createHmac("sha256", SECRET).update(body, "utf8").digest("hex")
  );
}

function workflowRun(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: RUN_ID,
    name: "Ops apply",
    head_sha: SHA,
    html_url: `https://github.com/${OWNER}/${REPO}/actions/runs/${RUN_ID}`,
    status: "waiting",
    conclusion: null,
    ...overrides,
  };
}

function requestedBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: "requested",
    environment: "operations",
    reviewers: [{ type: "User", reviewer: { login: "majodali" } }],
    workflow_run: workflowRun(),
    repository: { name: REPO, owner: { login: OWNER } },
    ...overrides,
  });
}

function resolvedBody(
  action: "approved" | "rejected",
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    action,
    workflow_run: workflowRun(),
    repository: { name: REPO, owner: { login: OWNER } },
    ...overrides,
  });
}

function repoWithState(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", NOW_SHA);
  repo.setFile(
    NOW_SHA,
    "orchestration/state.json",
    stateJson({
      schema: 0,
      project: `${OWNER}/${REPO}`,
      nodes: [node({ id: "P1-N001", title: "A node", stage: "done" })],
      tasks: [],
      decisions: [],
    }),
  );
  return repo;
}

const NOW_SHA = "e".repeat(40);

function appFor(repo: FakeRepository) {
  return createApp({
    webhook: {
      secret: async () => SECRET,
      projects: [{ owner: OWNER, repo: REPO }],
      now: () => NOW,
      storeFn: () =>
        new StateStore({ reader: repo, writer: repo, now: () => NOW }),
    },
  });
}

async function post(app: ReturnType<typeof createApp>, body: string) {
  return app.request("/github/webhook", {
    method: "POST",
    headers: {
      "X-GitHub-Event": "deployment_review",
      "X-Hub-Signature-256": sign(body),
    },
    body,
  });
}

function journalLines(repo: FakeRepository): string[] {
  const text =
    repo.files.get(repo.heads.get("main")!)?.get(journalPathFor(NOW)) ?? "";
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));
}

describe("signature verification applies the same way as for push", () => {
  it("refuses an unsigned deployment_review delivery with 401, nothing written", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const body = requestedBody();
    const res = await app.request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "deployment_review" },
      body,
    });
    expect(res.status).toBe(401);
    expect(journalLines(repo)).toEqual([]);
  });
});

describe("a requested delivery opens a deployment-wait line", () => {
  it("writes the wait's repository, run, workflow, environment, head commit and link", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const res = await post(app, requestedBody());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      deploymentWait: "opened",
    });
    expect(journalLines(repo)).toEqual([
      {
        event: "deployment-wait",
        ts: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        repository: `${OWNER}/${REPO}`,
        runId: String(RUN_ID),
        workflow: "Ops apply",
        environment: "operations",
        sha: SHA,
        url: `https://github.com/${OWNER}/${REPO}/actions/runs/${RUN_ID}`,
      },
    ]);
  });

  it("writes nothing a second time for a redelivered requested event (criterion 7)", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    await post(app, requestedBody());
    const res = await post(app, requestedBody());
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "already an open wait for this run",
    });
    expect(journalLines(repo)).toHaveLength(1);
  });

  it("writes nothing, and answers ignored, when no reviewer is named", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const res = await post(app, requestedBody({ reviewers: [] }));
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "no required reviewer named",
    });
    expect(journalLines(repo)).toEqual([]);
  });

  it("ignores a repository this deployment does not serve, writing nothing", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const res = await post(
      app,
      requestedBody({
        repository: { name: "elsewhere", owner: { login: "someone" } },
      }),
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "someone/elsewhere is not served",
    });
    expect(journalLines(repo)).toEqual([]);
  });

  it("ignores a delivery with no workflow run named", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const res = await post(app, requestedBody({ workflow_run: null }));
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "no required reviewer named",
    });
    expect(journalLines(repo)).toEqual([]);
  });
});

describe("an approved or rejected delivery clears the wait", () => {
  it("writes deployment-wait-cleared with the delivery's own status and conclusion", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    await post(app, requestedBody());
    const res = await post(
      app,
      resolvedBody("approved", {
        workflow_run: workflowRun({ status: "queued", conclusion: null }),
      }),
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      deploymentWait: "cleared",
    });
    expect(journalLines(repo)).toEqual([
      expect.objectContaining({ event: "deployment-wait" }),
      {
        event: "deployment-wait-cleared",
        ts: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        repository: `${OWNER}/${REPO}`,
        runId: String(RUN_ID),
        status: "queued",
        conclusion: null,
      },
    ]);
  });

  it("writes nothing for an approved delivery whose run is still waiting on another required reviewer", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    await post(app, requestedBody());
    const res = await post(
      app,
      resolvedBody("approved", {
        workflow_run: workflowRun({ status: "waiting" }),
      }),
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "still waiting on another required reviewer",
    });
    expect(journalLines(repo)).toHaveLength(1);
  });

  it("always clears a rejected delivery, even while the run still reads waiting", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    await post(app, requestedBody());
    const res = await post(
      app,
      resolvedBody("rejected", {
        workflow_run: workflowRun({ status: "waiting", conclusion: null }),
      }),
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      deploymentWait: "cleared",
    });
    expect(journalLines(repo)).toEqual([
      expect.objectContaining({ event: "deployment-wait" }),
      expect.objectContaining({
        event: "deployment-wait-cleared",
        status: "waiting",
      }),
    ]);
  });
});

describe("malformed deliveries", () => {
  it("answers 400 for a body that is not valid JSON", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const body = "not json";
    const res = await app.request("/github/webhook", {
      method: "POST",
      headers: {
        "X-GitHub-Event": "deployment_review",
        "X-Hub-Signature-256": sign(body),
      },
      body,
    });
    expect(res.status).toBe(400);
  });

  it("answers ok, ignored for a payload with no readable repository", async () => {
    const repo = repoWithState();
    const app = appFor(repo);
    const res = await post(app, JSON.stringify({ action: "requested" }));
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "unreadable deployment_review payload",
    });
  });
});

describe("the served project list, from the request scope rather than loadProjectList (node P6-N087, criterion 6)", () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("still opens a deployment wait for a repository MCP_PROJECT names, with no options.webhook.projects override", async () => {
    process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
    const repo = repoWithState();
    const app = createApp({
      webhook: {
        secret: async () => SECRET,
        now: () => NOW,
        storeFn: () =>
          new StateStore({ reader: repo, writer: repo, now: () => NOW }),
      },
    });
    const res = await post(app, requestedBody());
    expect(await res.json()).toMatchObject({
      ok: true,
      deploymentWait: "opened",
    });
  });

  it("still ignores a delivery for a repository outside that list", async () => {
    process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
    const repo = repoWithState();
    const app = createApp({
      webhook: {
        secret: async () => SECRET,
        now: () => NOW,
        storeFn: () =>
          new StateStore({ reader: repo, writer: repo, now: () => NOW }),
      },
    });
    const res = await post(
      app,
      requestedBody({
        repository: { name: "elsewhere", owner: { login: "someone" } },
      }),
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      ignored: "someone/elsewhere is not served",
    });
  });

  it("answers 500 server_misconfigured, never ignored, when no project list can be resolved at all", async () => {
    delete process.env.MCP_PROJECT;
    delete process.env.MCP_PROJECTS;
    const repo = repoWithState();
    const app = createApp({
      webhook: {
        secret: async () => SECRET,
        now: () => NOW,
        storeFn: () =>
          new StateStore({ reader: repo, writer: repo, now: () => NOW }),
      },
    });
    const res = await post(app, requestedBody());
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; reason: string };
    expect(body.error).toBe("server_misconfigured");
    expect(journalLines(repo)).toEqual([]);
  });
});
