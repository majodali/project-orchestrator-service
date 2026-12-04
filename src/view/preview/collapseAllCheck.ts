/**
 * A hand-run check of "Collapse all" above the tree (D476, node
 * P5-N075, criterion 1) — the same pattern `searchCheck.ts` uses, and
 * for the same reason: folding every branch at once is DOM behaviour
 * `appScript.ts` runs in a browser, which `npm test`'s fakes never
 * execute.
 *
 *   npx tsx src/view/preview/collapseAllCheck.ts
 *
 * It serves a fixture tree over an in-memory repository, with:
 *
 * - `P1-N001` a root, `P1-N002` its child, `P1-N003` a grandchild leaf
 *   — none needs the owner, so the server's default fold leaves
 *   `P1-N001` closed (`isDefaultOpen`, ../treePage.ts);
 * - `P1-N010`, an unrelated leaf root.
 *
 * Over one browser session it checks:
 *
 *   1. opening `P1-N001` by hand, then clicking "Collapse all", closes
 *      it again — every branch back to the tree's top level;
 *   2. the fold a click of "Collapse all" leaves survives a reload,
 *      the same way any other toggle does (D224).
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createHash } from "node:crypto";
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

const VIEW_TOKEN = "preview-collapse-all-check-token";

class InMemoryRepo implements CommitReader {
  readonly owner = "majodali";
  readonly repo = "project-orchestrator";
  readonly heads = new Map<string, string>();
  readonly files = new Map<string, Map<string, string>>();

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

/** A plain work node, specified, with no hold: the server's default
 * fold (`isDefaultOpen`, ../treePage.ts) leaves every node with
 * children closed, since none of them needs the owner. */
function plainNode(opts: {
  id: string;
  title: string;
  parent: string | null;
}): State["nodes"][number] {
  return {
    id: opts.id,
    kind: "work",
    title: opts.title,
    outcome: `${opts.title} exists and works.`,
    stage: "specified",
    parent: opts.parent,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: null,
    note: null,
  };
}

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      plainNode({ id: "P1-N001", title: "Alpha root", parent: null }),
      plainNode({ id: "P1-N002", title: "Bravo branch", parent: "P1-N001" }),
      plainNode({ id: "P1-N003", title: "Charlie leaf", parent: "P1-N002" }),
      plainNode({ id: "P1-N010", title: "Unrelated root", parent: null }),
    ],
    tasks: [],
    decisions: [],
  };
}

function stateJson(state: State): string {
  return JSON.stringify(state, null, 2) + "\n";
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
  click(selector: string): Promise<void>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

interface AmbientElement {
  getAttribute(name: string): string | null;
  tagName: string;
  open?: boolean;
  parentElement: AmbientElement | null;
}
declare const document: {
  querySelector(selector: string): AmbientElement | null;
};

let failed = false;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`PASS — ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    failed = true;
    console.error(`FAIL — ${name}${detail ? `: ${detail}` : ""}`);
  }
}

async function ownDetailsOpen(page: Page, nodeId: string): Promise<boolean> {
  return page.evaluate((id: string) => {
    const el = document.querySelector(`li[data-node="${id}"]`);
    const details = el as unknown as {
      firstElementChild: { tagName: string; open?: boolean } | null;
    } | null;
    const own = details?.firstElementChild;
    return !!own && own.tagName === "DETAILS" && own.open === true;
  }, nodeId);
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("collapse-all-check").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(fixtureState()));
  repo.heads.set("main", sha);

  const app = createApp({ view: { reader: repo } });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  const base = `http://127.0.0.1:${port}`;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  try {
    const cookieValue = signViewCookie(
      VIEW_TOKEN,
      Math.floor(Date.now() / 1000) + 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/majodali/project-orchestrator`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N010"]'),
      undefined,
      { timeout: 5_000 },
    );

    check(
      "the server's own default fold starts the branch closed",
      !(await ownDetailsOpen(page, "P1-N001")),
    );

    // 1. Open the branch by hand, then fold every branch back to the
    // tree's top level in one click.
    await page.click('li[data-node="P1-N001"] > details > summary');
    check(
      "opened by hand before the check",
      await ownDetailsOpen(page, "P1-N001"),
    );
    await page.click("[data-collapse-all]");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N001"]');
        const first = el ? el.parentElement : null;
        void first;
        const details = el as unknown as {
          firstElementChild: { open?: boolean } | null;
        } | null;
        return details?.firstElementChild?.open === false;
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      '"Collapse all" closes the branch again, back to the tree\'s top level',
      !(await ownDetailsOpen(page, "P1-N001")),
    );

    // 2. The fold "Collapse all" leaves survives a reload (D224), the
    // same way any other toggle does: open the branch again first, so
    // a false pass (the server's own default is already closed)
    // cannot hide a broken save.
    await page.click('li[data-node="P1-N001"] > details > summary');
    check("opened by hand again", await ownDetailsOpen(page, "P1-N001"));
    await page.click("[data-collapse-all]");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N001"]');
        const details = el as unknown as {
          firstElementChild: { open?: boolean } | null;
        } | null;
        return details?.firstElementChild?.open === false;
      },
      undefined,
      { timeout: 5_000 },
    );
    await page.goto(`${base}/view/majodali/project-orchestrator`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N010"]'),
      undefined,
      { timeout: 5_000 },
    );
    check(
      'the fold "Collapse all" left survives a reload',
      !(await ownDetailsOpen(page, "P1-N001")),
    );

    await context.close();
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
