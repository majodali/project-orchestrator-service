/**
 * A hand-run check of the project select at the top of every
 * project-scoped page (node P5-N048), against a real browser — the
 * same pattern `selfUpdateCheck.ts` and `treeSkeletonCheck.ts` use,
 * for the same reason: a real `<select>`'s `change` event, and a form
 * submitted with scripts disabled, are browser behaviour `npm test`'s
 * fakes never execute. `test/viewProjects.test.ts` covers the
 * `GET /view/go` route and the options rendered; this script is the
 * one place moving between two projects' trees by the select itself,
 * with and without script, runs in a real page (criterion 5).
 *
 *   npx tsx src/view/preview/projectSelectCheck.ts
 *
 * It starts `createApp()` on a free port, serving two in-memory
 * projects (read-only: this check makes no write). It checks:
 *
 *   1. with the script running, choosing the other project in the
 *      select opens that project's tree with no click of the button;
 *   2. from there, choosing the first project again opens its tree in
 *      turn — moving one way and back (criterion 5);
 *   3. with scripts disabled, the select alone does nothing until the
 *      "Go" button is clicked, which then opens the chosen project's
 *      tree (criterion 3, the no-script fallback).
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createRequire } from "node:module";
import { createServer } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "../../httpApp.js";
import type { State } from "../../model/schema.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-project-select-check-token";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` so this script does not import test-only code
 * into the preview path. Read-only: this check makes no write. */
class InMemoryRepo implements CommitReader {
  readonly heads = new Map<string, string>();
  readonly files = new Map<string, Map<string, string>>();

  constructor(
    readonly owner: string,
    readonly repo: string,
  ) {}

  setFile(sha: string, path: string, content: string): void {
    const atSha = this.files.get(sha) ?? new Map<string, string>();
    atSha.set(path, content);
    this.files.set(sha, atSha);
  }

  async resolveRef(ref?: string): Promise<ResolvedCommit> {
    const name = ref ?? "main";
    const sha = this.heads.get(name);
    if (sha === undefined) {
      throw new GithubFetchError(`could not resolve ref ${name}`, 422, "none");
    }
    return { ref: name, sha };
  }

  async readFileAtSha(sha: string, path: string): Promise<string> {
    const content = this.files.get(sha)?.get(path);
    if (content === undefined) {
      throw new GithubFetchError(`no ${path} at ${sha}`, 404, "Not Found");
    }
    return content;
  }
}

function stateFor(project: string, title: string): State {
  return {
    schema: 0,
    project,
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title,
        outcome: `${title} exists and works.`,
        stage: "broken-down",
        parent: null,
        repository: null,
        nextStep: "execute",
        after: [],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
    ],
    tasks: [],
    decisions: [],
  };
}

function repoFor(owner: string, repo: string, title: string): InMemoryRepo {
  const sha = "a".repeat(40);
  const r = new InMemoryRepo(owner, repo);
  r.setFile(
    sha,
    "orchestration/state.json",
    JSON.stringify(stateFor(`${owner}/${repo}`, title)),
  );
  r.heads.set("main", sha);
  return r;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address !== null
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

interface Chromium {
  launch(options?: { args?: string[] }): Promise<Browser>;
}
interface Browser {
  newContext(options: object): Promise<BrowserContext>;
  close(): Promise<void>;
}
interface BrowserContext {
  newPage(): Promise<Page>;
  addCookies(cookies: object[]): Promise<void>;
  close(): Promise<void>;
}
interface Page {
  goto(url: string): Promise<{ status(): number } | null>;
  selectOption(selector: string, value: string): Promise<string[]>;
  click(selector: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
  waitForURL(
    url: string | RegExp,
    options?: { timeout?: number },
  ): Promise<void>;
  url(): string;
}

let failed = false;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`PASS — ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    failed = true;
    console.error(`FAIL — ${name}${detail ? `: ${detail}` : ""}`);
  }
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECTS =
    "majodali/project-orchestrator,majodali/methodology-tools";
  delete process.env.MCP_PROJECT;
  delete process.env.MCP_AUTH_TOKEN;

  const first = repoFor(
    "majodali",
    "project-orchestrator",
    "The first project's root",
  );
  const second = repoFor(
    "majodali",
    "methodology-tools",
    "The second project's root",
  );

  const app = createApp({
    view: {
      projects: [
        { owner: first.owner, repo: first.repo, reader: first },
        { owner: second.owner, repo: second.repo, reader: second },
      ],
    },
  });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  const base = `http://127.0.0.1:${port}`;
  const firstPath = `/view/${first.owner}/${first.repo}`;
  const secondPath = `/view/${second.owner}/${second.repo}`;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  try {
    const cookieValue = signViewCookie(
      VIEW_TOKEN,
      Math.floor(Date.now() / 1000) + 3600,
    );

    // 1 & 2. With the script running, the select alone moves from one
    // project's tree to the other's and back, with no click of "Go"
    // (criterion 5, "moving from one project's tree to another's and
    // back").
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}${firstPath}`);
      const selected = await page.textContent(
        "[data-project-select] option[selected]",
      );
      check(
        "the first project's tree shows it selected",
        selected?.trim() === `${first.owner}/${first.repo}`,
        selected ?? "",
      );

      await page.selectOption(
        "[data-project-select] select",
        `${second.owner}/${second.repo}`,
      );
      await page.waitForURL(`${base}${secondPath}`, { timeout: 5_000 });
      check(
        "choosing the other project opens its tree with no click of the button",
        page.url() === `${base}${secondPath}`,
        page.url(),
      );

      await page.selectOption(
        "[data-project-select] select",
        `${first.owner}/${first.repo}`,
      );
      await page.waitForURL(`${base}${firstPath}`, { timeout: 5_000 });
      check(
        "choosing the first project again opens its tree in turn",
        page.url() === `${base}${firstPath}`,
        page.url(),
      );

      await context.close();
    }

    // 3. With scripts disabled, the select does nothing by itself; the
    // "Go" button submits the plain form (criterion 3).
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
        javaScriptEnabled: false,
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      const res = await page.goto(`${base}${firstPath}`);
      check(
        "the page renders with scripts disabled",
        res?.status() === 200,
        `status=${res?.status()}`,
      );

      await page.selectOption(
        "[data-project-select] select",
        `${second.owner}/${second.repo}`,
      );
      check(
        "choosing another project does nothing by itself with scripts disabled",
        page.url() === `${base}${firstPath}`,
        page.url(),
      );

      await page.click('[data-project-select] button[type="submit"]');
      await page.waitForURL(`${base}${secondPath}`, { timeout: 5_000 });
      check(
        "the button opens the chosen project's tree with scripts disabled",
        page.url() === `${base}${secondPath}`,
        page.url(),
      );

      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  if (failed) {
    console.error("\nsome checks failed");
    process.exitCode = 1;
  } else {
    console.log("\nall checks passed");
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exitCode = 1;
});
