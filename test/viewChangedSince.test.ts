import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { node, sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  SHA_B,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The nodes changed since a SHA (node P5-N019, X2 of the
 * specification of P5-N003, "Nodes worked on unattended, and
 * rework"): `GET /view/<owner>/<repo>/api/changed-since/<SHA>`, the
 * server half of the script's `localStorage` comparison (D224).
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function appOver(repo: FakeRepository) {
  return createApp({ view: { reader: repo, now: () => NOW } });
}

function changedSincePath(sha: string, owner = OWNER, repo = REPO): string {
  return `/view/${owner}/${repo}/api/changed-since/${sha}`;
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, json: (await res.json()) as { changed?: string[] } };
}

describe("GET /view/<owner>/<repo>/api/changed-since/<SHA>", () => {
  it("names the node whose stage changed between the two commits", async () => {
    const before = sampleState();
    const after = sampleState();
    after.nodes.find((n) => n.id === "P1-N006")!.stage = "executing";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_B);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(before));
    repo.setFile(SHA_B, "orchestration/state.json", stateJson(after));
    const { res, json } = await get(appOver(repo), changedSincePath(SHA_A));
    expect(res.status).toBe(200);
    expect(json.changed).toEqual(["P1-N006"]);
  });

  it("names a node added since the remembered commit", async () => {
    const before = sampleState();
    const after = sampleState();
    after.nodes.push(
      node({
        id: "P1-N010",
        title: "A node added after the remembered commit",
        stage: "identified",
        parent: "P1-N001",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_B);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(before));
    repo.setFile(SHA_B, "orchestration/state.json", stateJson(after));
    const { json } = await get(appOver(repo), changedSincePath(SHA_A));
    expect(json.changed).toContain("P1-N010");
  });

  it("answers nothing changed when the remembered commit is the current one", async () => {
    const state = sampleState();
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { json } = await get(appOver(repo), changedSincePath(SHA_A));
    expect(json.changed).toEqual([]);
  });

  it("answers 404, not an error page, for a SHA it cannot read: nothing to compare against", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
    const { res } = await get(appOver(repo), changedSincePath(SHA_B));
    expect(res.status).toBe(404);
  });

  it("answers 400 for something that is not a full commit SHA", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
    const { res } = await get(appOver(repo), changedSincePath("not-a-sha"));
    expect(res.status).toBe(400);
  });

  it("answers 404 for the wrong project, the same as the node panel", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
    const { res } = await get(
      appOver(repo),
      changedSincePath(SHA_A, "someone-else", "other-repo"),
    );
    expect(res.status).toBe(404);
  });

  it("is refused without the view cookie with a bare 401, not the 303 a document request gets", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
    const app = appOver(repo);
    const res = await app.request(changedSincePath(SHA_A));
    expect(res.status).toBe(401);
    expect(res.headers.get("Location")).toBeNull();
    expect(await res.text()).toBe("");
  });

  it("accepts only GET", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
    const app = appOver(repo);
    const res = await app.request(changedSincePath(SHA_A), {
      method: "POST",
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(405);
  });
});
