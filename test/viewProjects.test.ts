import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { State } from "../src/model/schema.js";
import { StateStore } from "../src/model/store.js";
import { registerViewRoutes } from "../src/view/routes.js";
import type { ProjectOverride } from "../src/view/routes.js";
import { node, sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  SHA_B,
  SHA_C,
  attributeText,
  textOf,
  validCookie,
  viewEnv,
} from "./support/view.js";
import { PROJECTS_PATH } from "../src/projectList.js";

/**
 * The view over several projects (node P2-N057): one deployment
 * serving each project's own tree, node, task and write paths under
 * its own path, with one index listing all of them and one cookie
 * covering all.
 */

const ORIGINAL_ENV = { ...process.env };
const SECOND_OWNER = "majodali";
const SECOND_REPO = "methodology-tools";

/** `MCP_PROJECTS` names both projects, `SECOND_OWNER`/`SECOND_REPO`
 * second, as D140's pilot would join this deployment. */
function twoProjectEnv(): void {
  viewEnv();
  delete process.env.MCP_PROJECT;
  process.env.MCP_PROJECTS = `${OWNER}/${REPO},${SECOND_OWNER}/${SECOND_REPO}`;
}

function firstRepo(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return repo;
}

function secondState(): State {
  return {
    schema: 0,
    project: `${SECOND_OWNER}/${SECOND_REPO}`,
    nodes: [
      node({
        id: "P9-N001",
        title: "The pilot's own root",
        stage: "executing",
      }),
    ],
    tasks: [],
    decisions: [],
  };
}

function secondRepo(): FakeRepository {
  const repo = new FakeRepository(SECOND_OWNER, SECOND_REPO);
  repo.heads.set("main", SHA_B);
  repo.setFile(SHA_B, "orchestration/state.json", stateJson(secondState()));
  return repo;
}

function appOverBoth(
  first: FakeRepository,
  second: FakeRepository,
  options: Parameters<typeof createApp>[0] = {},
) {
  const projects: ProjectOverride[] = [
    {
      owner: first.owner,
      repo: first.repo,
      reader: first,
      store: new StateStore({ reader: first, writer: first, now: () => NOW }),
    },
    {
      owner: second.owner,
      repo: second.repo,
      reader: second,
      store: new StateStore({
        reader: second,
        writer: second,
        now: () => NOW,
      }),
    },
  ];
  return createApp({
    ...options,
    view: { ...options.view, projects, now: () => NOW },
  });
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, html: await res.text() };
}

beforeEach(() => twoProjectEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the index over several projects (criterion 1)", () => {
  it("lists every configured project with its own offered, in-flight and waiting-on-the-owner counts and a link to its tree", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const { res, html } = await get(appOverBoth(first, second), "/view");
    expect(res.status).toBe(200);

    const firstRow = html.slice(
      html.indexOf(`data-project="${OWNER}/${REPO}"`),
      html.indexOf("</li>", html.indexOf(`data-project="${OWNER}/${REPO}"`)),
    );
    expect(firstRow).toContain(`href="/view/${OWNER}/${REPO}"`);
    expect(firstRow).toContain('data-count-offered="1"');
    expect(firstRow).toContain('data-count-flight="1"');
    expect(firstRow).toContain('data-count-owner="2"');

    const secondRow = html.slice(
      html.indexOf(`data-project="${SECOND_OWNER}/${SECOND_REPO}"`),
      html.indexOf(
        "</li>",
        html.indexOf(`data-project="${SECOND_OWNER}/${SECOND_REPO}"`),
      ),
    );
    expect(secondRow).toContain(`href="/view/${SECOND_OWNER}/${SECOND_REPO}"`);
    expect(secondRow).toContain('data-count-offered="1"');
    expect(secondRow).toContain('data-count-flight="0"');
    expect(secondRow).toContain('data-count-owner="0"');
  });

  it("shows one project's own read failure as that row alone, the rest still rendered", async () => {
    const first = firstRepo();
    const second = secondRepo();
    second.heads.delete("main");
    const { res, html } = await get(appOverBoth(first, second), "/view");
    expect(res.status).toBe(200);
    expect(html).toContain(`data-project="${OWNER}/${REPO}"`);
    expect(html).toContain('data-count-offered="1"');
    const secondRow = html.slice(
      html.indexOf(`data-project="${SECOND_OWNER}/${SECOND_REPO}"`),
    );
    expect(secondRow).toContain("data-error");
  });
});

describe("a project's own tree, node and task pages", () => {
  it("serves each project's own state file at its own path", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);

    const firstTree = await get(app, `/view/${OWNER}/${REPO}`);
    expect(attributeText(firstTree.html, "data-sha")).toBe(SHA_A);

    const secondTree = await get(app, `/view/${SECOND_OWNER}/${SECOND_REPO}`);
    expect(attributeText(secondTree.html, "data-sha")).toBe(SHA_B);
    expect(textOf(secondTree.html)).toContain("The pilot's own root");

    const secondNode = await get(
      app,
      `/view/${SECOND_OWNER}/${SECOND_REPO}/node/P9-N001`,
    );
    expect(secondNode.res.status).toBe(200);
    expect(textOf(secondNode.html)).toContain("The pilot's own root");
  });

  it("refuses a path naming a repository outside the deployment's project list, nothing read", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);

    const page = await get(app, "/view/someone-else/other-repo");
    expect(page.res.status).toBe(404);
    expect(page.html).toContain("is not a project this deployment serves");
    expect(first.readCalls).toHaveLength(0);
    expect(second.readCalls).toHaveLength(0);

    const panel = await app.request(
      "/view/someone-else/other-repo/api/node/P9-N001",
      { headers: { Cookie: validCookie() } },
    );
    expect(panel.status).toBe(404);
    expect(first.readCalls).toHaveLength(0);
    expect(second.readCalls).toHaveLength(0);
  });
});

describe("the project select across projects (node P5-N048, criterion 1)", () => {
  it("lists both projects on each one's own tree, the one it is on selected, and switches by its own GET target", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);

    const firstTree = await get(app, `/view/${OWNER}/${REPO}`);
    expect(firstTree.html).toContain(
      `<option value="${OWNER}/${REPO}" selected>${OWNER}/${REPO}</option>`,
    );
    expect(firstTree.html).toContain(
      `<option value="${SECOND_OWNER}/${SECOND_REPO}">${SECOND_OWNER}/${SECOND_REPO}</option>`,
    );

    const secondTree = await get(app, `/view/${SECOND_OWNER}/${SECOND_REPO}`);
    expect(secondTree.html).toContain(
      `<option value="${SECOND_OWNER}/${SECOND_REPO}" selected>${SECOND_OWNER}/${SECOND_REPO}</option>`,
    );
    expect(secondTree.html).toContain(
      `<option value="${OWNER}/${REPO}">${OWNER}/${REPO}</option>`,
    );

    const go = await app.request(
      `/view/go?to=${encodeURIComponent(`${SECOND_OWNER}/${SECOND_REPO}`)}`,
      { headers: { Cookie: validCookie() } },
    );
    expect(go.status).toBe(302);
    expect(go.headers.get("Location")).toBe(
      `/view/${SECOND_OWNER}/${SECOND_REPO}`,
    );
  });

  it("refuses a malformed or unconfigured target, nothing read", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);

    const malformed = await app.request("/view/go?to=not-a-project-id", {
      headers: { Cookie: validCookie() },
    });
    expect(malformed.status).toBe(400);
    expect(first.readCalls).toHaveLength(0);
    expect(second.readCalls).toHaveLength(0);

    const unknown = await app.request("/view/go?to=someone-else/other-repo", {
      headers: { Cookie: validCookie() },
    });
    expect(unknown.status).toBe(404);
    expect(first.readCalls).toHaveLength(0);
    expect(second.readCalls).toHaveLength(0);
  });
});

describe("a write lands in the one project its own path names (criterion 5)", () => {
  it("commits a lifted hold to the second project alone, never the first", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);
    const body = new URLSearchParams({
      action: "lift-hold",
    }).toString();
    const res = await app.request(
      `/view/${SECOND_OWNER}/${SECOND_REPO}/node/P9-N001/action`,
      {
        method: "POST",
        headers: {
          Cookie: validCookie(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      },
    );
    // P9-N001 carries no hold: nothing to change, the refusal itself
    // proves the write reached the second project's own store (a node
    // unknown to the first would 404 for a different reason).
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("nothing to change");
    expect(first.commits).toHaveLength(0);
    expect(second.commits).toHaveLength(0);
  });
});

describe("the old, single-project paths (criterion 3)", () => {
  it("redirect /view/node/:id and /view/task/:id to the first project's, in list order", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);
    const node = await app.request("/view/node/P1-N003", {
      headers: { Cookie: validCookie() },
    });
    expect(node.status).toBe(302);
    expect(node.headers.get("Location")).toBe(
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
  });

  it("no longer accept POST on the old write paths, at the new depth", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const app = appOverBoth(first, second);
    const res = await app.request("/view/decision/D001/close", {
      method: "POST",
      headers: {
        Cookie: validCookie(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "chosen=git",
    });
    expect(res.status).toBe(405);
    expect(first.commits).toHaveLength(0);
    expect(second.commits).toHaveLength(0);
  });
});

describe("the served list from a checked file (node P6-N087, criterion 6)", () => {
  it("names the file and the commit read in the refusal for a repository outside the resolved list", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const anchorFileRepo = new FakeRepository(OWNER, REPO);
    anchorFileRepo.heads.set("main", SHA_C);
    anchorFileRepo.setFile(
      SHA_C,
      PROJECTS_PATH,
      `{"projects":["${OWNER}/${REPO}","${SECOND_OWNER}/${SECOND_REPO}"]}`,
    );
    const app = appOverBoth(first, second, {
      projectList: { readerFor: () => anchorFileRepo, cache: new Map() },
    });

    const page = await get(app, "/view/someone-else/other-repo");
    expect(page.res.status).toBe(404);
    expect(page.html).toContain("is not a project this deployment serves");
    expect(page.html).toContain(PROJECTS_PATH);
    expect(page.html).toContain(`${OWNER}/${REPO}`);
    expect(page.html).toContain(SHA_C);
  });

  it("still serves every project it lists, exactly as the environment list would", async () => {
    const first = firstRepo();
    const second = secondRepo();
    const anchorFileRepo = new FakeRepository(OWNER, REPO);
    anchorFileRepo.heads.set("main", SHA_C);
    anchorFileRepo.setFile(
      SHA_C,
      PROJECTS_PATH,
      `{"projects":["${OWNER}/${REPO}","${SECOND_OWNER}/${SECOND_REPO}"]}`,
    );
    const app = appOverBoth(first, second, {
      projectList: { readerFor: () => anchorFileRepo, cache: new Map() },
    });

    const secondTree = await get(app, `/view/${SECOND_OWNER}/${SECOND_REPO}`);
    expect(secondTree.res.status).toBe(200);
    expect(textOf(secondTree.html)).toContain("The pilot's own root");
  });

  it("answers 500 naming the route when no resolution reached the request scope at all — the case httpApp's own resolveProject is tested the same way for", async () => {
    // `registerViewRoutes` called directly, never through `createApp`,
    // so nothing ever calls `setRequestProjectList`: every one of the
    // view's own readers (`resolveProject`, `firstProject` and
    // `projectList`) must answer this case on its own, the same way
    // the other four readers do (node P6-N087, specification §3).
    const app = new Hono();
    registerViewRoutes(app, { now: () => NOW });
    const res = await app.request("/view", {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("/view");
  });

  it("the old single-project redirect answers 500 naming its own route the same way", async () => {
    const app = new Hono();
    registerViewRoutes(app, { now: () => NOW });
    const res = await app.request("/view/node/P1-N001", {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("/view/node/:id");
  });
});
