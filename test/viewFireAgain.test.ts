import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { FireResponse } from "../src/fire/client.js";
import type { FireRuntime } from "../src/fire/run.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson } from "./support/states.js";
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
 * The view's own "Fire again" button (node P5-N100, criteria 3 and
 * 4): `POST /view/<owner>/<repo>/node/<id>/fire-again` re-fires one
 * node and step the owner chose by hand, through `runFireAgain`
 * (../src/fire/run.js) — never `decideFires`' own candidate order or
 * its bare-attempt caps, and never a write of
 * `orchestration/state.json`.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

const OK_RESPONSE: FireResponse = {
  type: "routine_fire",
  claudeCodeSessionId: "session_fired",
  claudeCodeSessionUrl: "https://claude.ai/code/session_fired",
};

const FIRE_SETTINGS = {
  fire: {
    enabled: true,
    repositories: {
      "majodali/project-orchestrator": {
        implementer: { trig: "trig_impl", secret: "fire/impl" },
        reviewer: { trig: "trig_review", secret: "fire/review" },
      },
    },
  },
};

function stateWithOfferedExecute(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P1-N001",
        title: "A node that offers execute",
        stage: "specified",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function stateWithOfferedVerify(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P1-N001",
        title: "A node under verification",
        stage: "verifying",
      }),
      node({
        id: "P1-N002",
        kind: "check",
        title: "Verification of the node",
        stage: "specified",
        parent: "P1-N001",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function repoWithFireSettings(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify(FIRE_SETTINGS),
  );
  return repo;
}

function journalAtHead(repo: FakeRepository): Record<string, unknown>[] {
  const sha = repo.heads.get("main")!;
  const text = repo.files.get(sha)!.get(journalPathFor(NOW)) ?? "";
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l));
}

function fireAgainPath(owner: string, repo: string, id: string): string {
  return `/view/${owner}/${repo}/node/${id}/fire-again`;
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

describe("POST /view/<owner>/<repo>/node/<id>/fire-again", () => {
  it("fires the node's own offered step again, recording who started a session", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => OK_RESPONSE,
      now: () => NOW,
    };
    const app = createApp({
      view: {
        reader: repo,
        store,
        pullRequests: new FakePullRequests(),
        now: () => NOW,
        fire,
      },
    });
    const { res, operation } = await post(
      app,
      fireAgainPath(OWNER, REPO, "P1-N001"),
      { step: "execute" },
    );
    expect(res.status).toBe(200);
    expect(operation?.started).toBe(true);
    expect(operation?.message).toContain("session started");
    const fired = journalAtHead(repo).filter((l) => l.event === "fired");
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      node: "P1-N001",
      step: "execute",
      session: "the owner, in the view",
    });
    const firedSession = journalAtHead(repo).filter(
      (l) => l.event === "fired-session",
    );
    expect(firedSession).toHaveLength(1);
  });

  it("fires a check child's own verify step, named by target, with the panel node's own id as the route and the redirect", async () => {
    const repo = repoWithFireSettings(stateWithOfferedVerify());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => OK_RESPONSE,
      now: () => NOW,
    };
    const app = createApp({
      view: {
        reader: repo,
        store,
        pullRequests: new FakePullRequests(),
        now: () => NOW,
        fire,
      },
    });
    const { res } = await post(app, fireAgainPath(OWNER, REPO, "P1-N001"), {
      step: "verify",
      target: "P1-N002",
    });
    expect(res.status).toBe(200);
    const fired = journalAtHead(repo).filter((l) => l.event === "fired");
    expect(fired).toMatchObject([{ node: "P1-N002", step: "verify" }]);
  });

  it("refuses a step that is not one of the five, naming why, and fires nothing", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => OK_RESPONSE,
      now: () => NOW,
    };
    const app = createApp({
      view: { reader: repo, store, now: () => NOW, fire },
    });
    const { res, operation } = await post(
      app,
      fireAgainPath(OWNER, REPO, "P1-N001"),
      { step: "launch-rockets" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("is not a step");
    expect(journalAtHead(repo).filter((l) => l.event === "fired")).toEqual([]);
  });

  it("refuses when the node no longer offers that step", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => OK_RESPONSE,
      now: () => NOW,
    };
    const app = createApp({
      view: { reader: repo, store, now: () => NOW, fire },
    });
    const { res, operation } = await post(
      app,
      fireAgainPath(OWNER, REPO, "P1-N001"),
      { step: "verify" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("no longer offers");
  });

  it("refuses when no scheduled task is configured for the role and repository", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithOfferedExecute()),
    );
    repo.setFile(SHA_A, journalPathFor(NOW), "");
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify({ fire: { enabled: true, repositories: {} } }),
    );
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => OK_RESPONSE,
      now: () => NOW,
    };
    const app = createApp({
      view: { reader: repo, store, now: () => NOW, fire },
    });
    const { res, operation } = await post(
      app,
      fireAgainPath(OWNER, REPO, "P1-N001"),
      { step: "execute" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("no scheduled task is configured");
  });

  it("refuses when no fire runtime resolves at all", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const app = createApp({ view: { reader: repo, store, now: () => NOW } });
    const { res, operation } = await post(
      app,
      fireAgainPath(OWNER, REPO, "P1-N001"),
      { step: "execute" },
    );
    expect(res.status).toBe(400);
    expect(operation?.started).toBe(false);
    expect(operation?.message).toContain("not configured");
  });

  it("answers that no session started, without refusing, when the endpoint's own call leaves one out", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const fire: FireRuntime = {
      settingsReader: repo,
      getToken: async () => "sk-ant-oat01-fake",
      fire: async () => ({ type: "routine_fire" }) as FireResponse,
      now: () => NOW,
    };
    const app = createApp({
      view: { reader: repo, store, now: () => NOW, fire },
    });
    const { res, operation } = await post(
      app,
      fireAgainPath(OWNER, REPO, "P1-N001"),
      { step: "execute" },
    );
    expect(res.status).toBe(200);
    expect(operation?.started).toBe(true);
    expect(operation?.message).toContain("no session started");
    const fireNoSession = journalAtHead(repo).filter(
      (l) => l.event === "fire-no-session",
    );
    expect(fireNoSession).toHaveLength(1);
  });

  it("accepts only POST", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const app = createApp({ view: { reader: repo, store, now: () => NOW } });
    const res = await app.request(fireAgainPath(OWNER, REPO, "P1-N001"), {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(405);
  });

  it("refuses a request with no view cookie", async () => {
    const repo = repoWithFireSettings(stateWithOfferedExecute());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const app = createApp({ view: { reader: repo, store, now: () => NOW } });
    const res = await app.request(fireAgainPath(OWNER, REPO, "P1-N001"), {
      method: "POST",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/view/sign-in");
  });
});
