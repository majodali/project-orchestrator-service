/**
 * A hand-run check of band 1, the project bar (node P5-N063, C1, "The
 * page that fits one screen", criterion 7) — the same pattern
 * `fullWidthCheck.ts` uses. It serves a small fixture and checks, in
 * one browser session, at 1600 × 1000:
 *
 *   1. `[data-band="project"]` is one row at most 40px tall, holding
 *      the project select, the status chips and the collapsed
 *      provenance control (`[data-provenance]`);
 *   2. closed, the provenance control shows none of the repository,
 *      the full commit, the requested ref, the fetch time or the
 *      source line's authority sentence;
 *   3. opened, it shows all five.
 *
 *   npx tsx src/view/preview/landingBandOneCheck.ts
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

const VIEW_TOKEN = "preview-landing-band-one-check-token";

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

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "A quiet root",
        outcome: "The root exists and works.",
        stage: "done",
        parent: null,
        repository: null,
        nextStep: "execute",
        after: [],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: "2026-11-01",
        note: null,
      },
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
  evaluate<T>(fn: (arg: never) => T): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

declare const document: {
  querySelector(selector: string): {
    getBoundingClientRect(): { height: number };
    textContent: string | null;
    innerText: string;
    hasAttribute(name: string): boolean;
  } | null;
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

/** The band's *visible* text: `innerText`, not `textContent`, since a
 * closed `<details>`'s content stays in the DOM (`textContent` would
 * see it) but is not rendered (`innerText` respects that, the way
 * criterion 7 means "shows" and "appears only when it is opened"). */
async function bandOneText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.querySelector('[data-band="project"]');
    return el ? el.innerText : "";
  }) as Promise<string>;
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("landing-band-one-check").digest("hex");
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
      viewport: { width: 1600, height: 1000 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    const res = await page.goto(`${base}/view/majodali/project-orchestrator`);
    check("loads", res?.status() === 200, `status=${res?.status()}`);
    await page.waitForFunction(
      () => !!document.querySelector('[data-band="project"]'),
      undefined,
      { timeout: 5_000 },
    );

    const height = await page.evaluate(
      () =>
        document.querySelector('[data-band="project"]')!.getBoundingClientRect()
          .height,
    );
    console.log(`  band 1 height = ${height}px`);
    check(
      "band 1 is at most 40px tall",
      (height as number) <= 40,
      `height=${height}`,
    );

    const hasSelect = await page.evaluate(
      () =>
        !!document.querySelector('[data-band="project"] [data-project-select]'),
    );
    check("band 1 holds the project select", hasSelect);

    const hasChips = await page.evaluate(
      () => !!document.querySelector('[data-band="project"] [data-chips]'),
    );
    check("band 1 holds the status chips", hasChips);

    const hasProvenance = await page.evaluate(
      () => !!document.querySelector('[data-band="project"] [data-provenance]'),
    );
    check("band 1 holds the provenance control", hasProvenance);

    const provenanceOpenBefore = await page.evaluate(() =>
      (
        document.querySelector(
          '[data-band="project"] [data-provenance]',
        ) as unknown as { hasAttribute(name: string): boolean }
      ).hasAttribute("open"),
    );
    check("the provenance control starts closed", !provenanceOpenBefore);

    const closedText = await bandOneText(page);
    check(
      "closed, band 1 shows no repository, commit, ref, fetch time or authority sentence",
      !/Repository:/.test(closedText) &&
        !/Commit:/.test(closedText) &&
        !/Ref requested:/.test(closedText) &&
        !/Fetched:/.test(closedText) &&
        !/progress truth during the rebuild/.test(closedText),
      JSON.stringify(closedText.slice(0, 200)),
    );

    await page.click('[data-band="project"] [data-provenance] summary');
    await page.waitForFunction(
      () =>
        (
          document.querySelector(
            '[data-band="project"] [data-provenance]',
          ) as unknown as { hasAttribute(name: string): boolean }
        ).hasAttribute("open"),
      undefined,
      { timeout: 5_000 },
    );

    const openText = await bandOneText(page);
    check(
      "opened, band 1 shows the repository, the full commit, the requested ref, the fetch time and the authority sentence",
      /Repository:/.test(openText) &&
        /Commit:/.test(openText) &&
        /Ref requested:/.test(openText) &&
        /Fetched:/.test(openText) &&
        /progress truth during the rebuild/.test(openText),
      JSON.stringify(openText.slice(0, 400)),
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
