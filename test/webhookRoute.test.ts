import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { StateStore } from "../src/model/store.js";
import {
  FakeRepository,
  FakeVersionMarker,
  NOW,
  OWNER,
  REPO,
} from "./support/view.js";
import { node, stateJson } from "./support/states.js";

/**
 * `POST /github/webhook` (node P2-N025, C5; the specification of
 * P2-N025, "C5 — GitHub's notifications"; criterion 18).
 */

const SECRET = "the webhook's own secret";

function sign(body: string): string {
  return (
    "sha256=" + createHmac("sha256", SECRET).update(body, "utf8").digest("hex")
  );
}

function pushBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    ref: "refs/heads/main",
    after: "a".repeat(40),
    repository: {
      name: REPO,
      owner: { login: OWNER },
      default_branch: "main",
    },
    sender: { type: "User" },
    commits: [{ modified: ["orchestration/state.json"] }],
    ...overrides,
  });
}

function app(options: { marker?: FakeVersionMarker } = {}) {
  return createApp({
    webhook: {
      secret: async () => SECRET,
      projects: [{ owner: OWNER, repo: REPO }],
      marker: options.marker,
      now: () => NOW,
    },
  });
}

async function post(
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app().request("/github/webhook", {
    method: "POST",
    headers: { "X-GitHub-Event": "push", ...headers },
    body,
  });
}

describe("signature verification (criterion 18a/b)", () => {
  it("accepts a correctly signed push", async () => {
    const body = pushBody();
    const res = await post(body, { "X-Hub-Signature-256": sign(body) });
    expect(res.status).toBe(200);
  });

  it("refuses an unsigned delivery with 401, nothing read or written", async () => {
    const marker = new FakeVersionMarker();
    const res = await createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        marker,
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push" },
      body: pushBody(),
    });
    expect(res.status).toBe(401);
    expect(marker.writes).toHaveLength(0);
  });

  it("refuses a delivery signed with the wrong secret with 401, nothing read or written", async () => {
    const marker = new FakeVersionMarker();
    const body = pushBody();
    const wrongSignature =
      "sha256=" +
      createHmac("sha256", "not the secret").update(body, "utf8").digest("hex");
    const res = await createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        marker,
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: {
        "X-GitHub-Event": "push",
        "X-Hub-Signature-256": wrongSignature,
      },
      body,
    });
    expect(res.status).toBe(401);
    expect(marker.writes).toHaveLength(0);
  });

  it("answers 500 when the webhook secret cannot be read", async () => {
    const res = await createApp({
      webhook: {
        secret: async () => {
          throw new Error("Secrets Manager unavailable");
        },
        projects: [{ owner: OWNER, repo: REPO }],
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push" },
      body: pushBody(),
    });
    expect(res.status).toBe(500);
  });
});

describe("events other than push", () => {
  it("answers 200, ignored, for a ping delivery (sent when the webhook is created)", async () => {
    const body = pushBody();
    const res = await app().request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "ping", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ignored: "event ping" });
  });
});

describe("the one case that writes: an unexpected commit to an owned path (criterion 18d)", () => {
  it("writes the marker's unexpected field for a non-bot push with no known serviceSha", async () => {
    const marker = new FakeVersionMarker();
    const a = createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        marker,
        now: () => NOW,
      },
    });
    const body = pushBody();
    const res = await a.request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, unexpected: true });
    expect(marker.writes).toHaveLength(1);
    const written = marker.writes[0]!;
    expect(written.owner).toBe(OWNER);
    expect(written.repo).toBe(REPO);
    expect(written.data.sha).toBe("a".repeat(40));
    expect(written.data.serviceSha).toBeNull();
    expect(written.data.unexpected).toEqual({
      sha: "a".repeat(40),
      at: NOW.toISOString(),
      paths: ["orchestration/state.json"],
    });
  });

  it("carries the marker's own last serviceSha forward unchanged", async () => {
    const marker = new FakeVersionMarker();
    await marker.write(OWNER, REPO, {
      sha: "c".repeat(40),
      writtenAt: "2026-12-01T00:00:00.000Z",
      serviceSha: "c".repeat(40),
    });
    const body = pushBody({ after: "d".repeat(40) });
    const res = await createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        marker,
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(res.status).toBe(200);
    expect(marker.writes).toHaveLength(2); // the setup write, then this one
    expect(marker.writes[1]!.data.serviceSha).toBe("c".repeat(40));
    expect(marker.writes[1]!.data.sha).toBe("d".repeat(40));
  });
});

describe("pushes the webhook ignores, writing nothing (18e's service-made case included)", () => {
  async function runWith(
    overrides: Record<string, unknown>,
    marker: FakeVersionMarker,
  ): Promise<Response> {
    const body = pushBody(overrides);
    return createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        marker,
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
  }

  it("ignores a push to a branch other than the default", async () => {
    const marker = new FakeVersionMarker();
    const res = await runWith({ ref: "refs/heads/feature" }, marker);
    expect(await res.json()).toMatchObject({
      ignored: "not the default branch",
    });
    expect(marker.writes).toHaveLength(0);
  });

  it("ignores a push to a repository this deployment does not serve", async () => {
    const marker = new FakeVersionMarker();
    const res = await runWith(
      {
        repository: {
          name: "elsewhere",
          owner: { login: "someone" },
          default_branch: "main",
        },
      },
      marker,
    );
    expect(await res.json()).toMatchObject({
      ignored: "someone/elsewhere is not served",
    });
    expect(marker.writes).toHaveLength(0);
  });

  it("ignores a push that touches no owned path", async () => {
    const marker = new FakeVersionMarker();
    const res = await runWith(
      { commits: [{ modified: ["README.md"] }] },
      marker,
    );
    expect(await res.json()).toMatchObject({
      ignored: "touches no owned path",
    });
    expect(marker.writes).toHaveLength(0);
  });

  it("ignores a push with no version marker configured", async () => {
    const body = pushBody();
    const res = await createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(await res.json()).toMatchObject({
      ignored: "no version marker configured",
    });
  });

  it("ignores a push whose sender is the App's own bot (no alert for the service's own push)", async () => {
    const marker = new FakeVersionMarker();
    const res = await runWith({ sender: { type: "Bot" } }, marker);
    expect(await res.json()).toMatchObject({
      ignored: "the service's own push",
    });
    expect(marker.writes).toHaveLength(0);
  });

  it("ignores a push whose head matches the marker's last known serviceSha (no alert for the service's own push)", async () => {
    const marker = new FakeVersionMarker();
    const sha = "a".repeat(40);
    await marker.write(OWNER, REPO, {
      sha,
      writtenAt: "2026-12-01T00:00:00.000Z",
      serviceSha: sha,
    });
    const res = await runWith({ after: sha, sender: { type: "User" } }, marker);
    expect(await res.json()).toMatchObject({
      ignored: "the service's own push",
    });
    expect(marker.writes).toHaveLength(1); // only the setup write above
  });
});

describe("the service's own next write clears the alert (criterion 18d: before any write of the service's meets it)", () => {
  it("leaves unexpected null again once StateStore makes its next commit", async () => {
    const marker = new FakeVersionMarker();
    const body = pushBody();
    const webhookRes = await createApp({
      webhook: {
        secret: async () => SECRET,
        projects: [{ owner: OWNER, repo: REPO }],
        marker,
        now: () => NOW,
      },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(await webhookRes.json()).toMatchObject({ unexpected: true });
    expect((await marker.read(OWNER, REPO))?.unexpected).not.toBeNull();

    const repo = new FakeRepository();
    repo.heads.set("main", "e".repeat(40));
    repo.setFile(
      "e".repeat(40),
      "orchestration/state.json",
      stateJson({
        schema: 0,
        project: `${OWNER}/${REPO}`,
        nodes: [node({ id: "P2-N001", title: "A node", stage: "specified" })],
        tasks: [],
        decisions: [],
      }),
    );
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
      marker,
    });
    await store.write("a write", (state) => {
      state.nodes[0]!.note = "touched";
      return { task: null, node: "P2-N001", session: null, note: "touched" };
    });

    expect((await marker.read(OWNER, REPO))?.unexpected).toBeNull();
  });
});

describe("the served project list, from the request scope rather than loadProjectList (node P6-N087, criterion 6)", () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("still serves a push for a repository MCP_PROJECT names, with no options.webhook.projects override", async () => {
    process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
    const marker = new FakeVersionMarker();
    const body = pushBody();
    const res = await createApp({
      webhook: { secret: async () => SECRET, marker, now: () => NOW },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(await res.json()).toMatchObject({ unexpected: true });
  });

  it("still ignores a push for a repository outside that list", async () => {
    process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
    const marker = new FakeVersionMarker();
    const body = pushBody({
      repository: {
        name: "elsewhere",
        owner: { login: "someone" },
        default_branch: "main",
      },
    });
    const res = await createApp({
      webhook: { secret: async () => SECRET, marker, now: () => NOW },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(await res.json()).toMatchObject({
      ignored: "someone/elsewhere is not served",
    });
  });

  it("answers 500 server_misconfigured, never ignored, when no project list can be resolved at all", async () => {
    delete process.env.MCP_PROJECT;
    delete process.env.MCP_PROJECTS;
    const marker = new FakeVersionMarker();
    const body = pushBody();
    const res = await createApp({
      webhook: { secret: async () => SECRET, marker, now: () => NOW },
    }).request("/github/webhook", {
      method: "POST",
      headers: { "X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body) },
      body,
    });
    expect(res.status).toBe(500);
    const json = (await res.json()) as { error: string; reason: string };
    expect(json.error).toBe("server_misconfigured");
    expect(marker.writes).toHaveLength(0);
  });
});
