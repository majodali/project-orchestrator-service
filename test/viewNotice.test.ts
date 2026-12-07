import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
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
 * "Note friction here" (P5-N111, criterion 3): the view's own control
 * on a node, writing one entry to the project's improvement list with
 * the node as its place and `source: "owner"`. Its answer is shown as
 * an operation's is (node P5-N087): JSON for the script, a plain page
 * naming the result otherwise.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function repoWith(state: State = sampleState()): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    view: { reader: repo, store, now: () => NOW },
  });
}

function noticePath(owner: string, repo: string, id: string): string {
  return `/view/${owner}/${repo}/node/${id}/notice`;
}

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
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
      Accept: "application/json",
    },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as {
    operation?: { started: boolean; message: string };
  };
  return { res, operation: data.operation };
}

describe("POST /view/<owner>/<repo>/node/<id>/notice", () => {
  it("writes one improvement entry naming the node, source owner, and commits", async () => {
    const repo = repoWith();
    const app = appOver(repo);
    const { res, operation } = await post(
      app,
      noticePath(OWNER, REPO, "P1-N002"),
      { text: "This step took three tries to get right." },
    );
    expect(res.status).toBe(200);
    expect(operation?.started).toBe(true);
    const s = stateAtHead(repo);
    expect(s.improvements).toEqual([
      {
        id: "IE-1",
        at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "owner",
        by: "the owner, in the view",
        place: { node: "P1-N002" },
        text: "This step took three tries to get right.",
      },
    ]);
    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    expect(journal).toContain("improvement_add IE-1");
  });

  it("refuses empty text, committing nothing", async () => {
    const repo = repoWith();
    const app = appOver(repo);
    const { res, operation } = await post(
      app,
      noticePath(OWNER, REPO, "P1-N002"),
      { text: "" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a node that does not exist, committing nothing", async () => {
    const repo = repoWith();
    const app = appOver(repo);
    const { res, operation } = await post(
      app,
      noticePath(OWNER, REPO, "P9-N999"),
      { text: "Friction on a node that isn't there." },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(repo.commits).toHaveLength(0);
  });
});
