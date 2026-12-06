/**
 * A hand-run check of the search box above the tree (node P5-N067,
 * C5, "Search, and reach in two actions", criteria 1 to 3; node
 * P5-N088, criteria 1 and 3, extending it to decisions and check
 * nodes) — the same pattern `nextAttentionCheck.ts` uses, and for the
 * same reason: filtering as the owner types, and restoring the fold
 * state when the box is cleared, are DOM behaviour `appScript.ts` runs
 * in a browser, which `npm test`'s fakes never execute.
 *
 *   npx tsx src/view/preview/searchCheck.ts
 *
 * It serves a fixture tree over an in-memory repository, with:
 *
 * - a chain five levels deep, `P1-N001` to `P1-N006`, the title of the
 *   deepest, `P1-N006`, carrying the term "zephyr";
 * - an unrelated branch, `P1-N010`/`P1-N011`, matching nothing;
 * - `P1-N020`, a root whose title does not carry the term but whose
 *   outcome does;
 * - `P1-N099`, a root matched only by its identifier;
 * - `P1-N030`, a root with an open decision, `D500`, and a hidden
 *   check child, `P1-N031` (done, no hold, no open task — no row of
 *   its own), which itself carries an open decision, `D502`;
 * - `P1-N040`, a root with a closed, standing decision, `D501`.
 *
 * Over one browser session it checks (node P5-N067's criteria 1 to
 * 3):
 *
 *   1. typing "zephyr" shows `P1-N006` and its whole ancestor path
 *      (`P1-N001` to `P1-N005`), shows `P1-N020` (an outcome match,
 *      never shown as text), shows `P1-N099` when searched by its own
 *      identifier, and hides the unrelated branch, whose subtree holds
 *      no match;
 *   2. with the term still in the box, clicking `P1-N006`'s row (the
 *      second action) selects it, unfolds every ancestor's
 *      `<details>` and opens its panel;
 *   3. clearing the box restores the fold state the owner had before
 *      typing — including a node opened by hand, and the chain's own
 *      root, auto-opened only for the search and closed again once it
 *      is cleared;
 *
 * and (node P5-N088's criteria 1 and 3, decisions and check nodes):
 *
 *   4. typing `D500`'s id shows `P1-N030`, and the second action opens
 *      its panel with `D500` inside it;
 *   5. typing `D501`'s id (closed) shows `P1-N040`, and the second
 *      action opens its panel with the closed-decisions `<details>`
 *      open and `D501` inside it — nothing showed a closed decision
 *      anywhere in the panel before this node;
 *   6. typing `P1-N031`'s id (the hidden check node) shows `P1-N030`,
 *      its parent, and the second action opens that parent's panel
 *      with the verification's own anchor, `[data-verify-of]`, inside
 *      it;
 *   7. typing `D502`'s id (a decision on the check node itself) shows
 *      `P1-N030` too, and opens the same panel with `D502` inside it —
 *      "reached the same way" as the check node's own id.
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

const VIEW_TOKEN = "preview-search-check-token";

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
 * fold (`isOpen`, ../treePage.ts) leaves every node with children
 * closed, since none of them needs the owner. */
function plainNode(opts: {
  id: string;
  title: string;
  parent: string | null;
  outcome?: string;
}): State["nodes"][number] {
  return {
    id: opts.id,
    kind: "work",
    title: opts.title,
    outcome: opts.outcome ?? `${opts.title} exists and works.`,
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

/** A hidden check node — done, no hold, no open task
 * (`isHiddenCheck`, ../../model/check.ts) — so it carries no row of
 * its own in the tree. */
function hiddenCheckNode(opts: {
  id: string;
  parent: string;
}): State["nodes"][number] {
  return {
    id: opts.id,
    kind: "check",
    title: "Verification",
    outcome: null,
    stage: "done",
    parent: opts.parent,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: "2026-11-01",
    note: null,
  };
}

function decisionFixture(opts: {
  id: string;
  node: string;
  question: string;
  chosen?: string | null;
  decided?: string | null;
  standing?: boolean;
}): State["decisions"][number] {
  return {
    id: opts.id,
    node: opts.node,
    question: opts.question,
    options: [],
    default: null,
    chosen: opts.chosen ?? null,
    decided: opts.decided ?? null,
    rationale: null,
    answeredBy: null,
    ownerWords: null,
    standing: opts.standing ?? false,
    source: null,
    replaces: null,
    replacedBy: null,
  };
}

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      plainNode({ id: "P1-N001", title: "Alpha root", parent: null }),
      plainNode({ id: "P1-N002", title: "Bravo branch", parent: "P1-N001" }),
      plainNode({ id: "P1-N003", title: "Charlie branch", parent: "P1-N002" }),
      plainNode({ id: "P1-N004", title: "Delta branch", parent: "P1-N003" }),
      plainNode({ id: "P1-N005", title: "Echo branch", parent: "P1-N004" }),
      plainNode({
        id: "P1-N006",
        title: "Foxtrot Zephyr leaf",
        parent: "P1-N005",
      }),
      plainNode({ id: "P1-N010", title: "Unrelated root", parent: null }),
      plainNode({
        id: "P1-N011",
        title: "Unrelated leaf",
        parent: "P1-N010",
      }),
      plainNode({
        id: "P1-N020",
        title: "Gamma node",
        parent: null,
        outcome: "The outcome mentions zephyr here, not the title.",
      }),
      plainNode({ id: "P1-N099", title: "Omega node", parent: null }),
      plainNode({ id: "P1-N030", title: "Gizmo root", parent: null }),
      hiddenCheckNode({ id: "P1-N031", parent: "P1-N030" }),
      plainNode({ id: "P1-N040", title: "Widget root", parent: null }),
    ],
    tasks: [],
    decisions: [
      decisionFixture({
        id: "D500",
        node: "P1-N030",
        question: "Is the gizmo approved for launch?",
      }),
      decisionFixture({
        id: "D501",
        node: "P1-N040",
        question: "Did the widget ship on schedule?",
        chosen: "yes",
        decided: "2026-11-01",
        standing: true,
      }),
      decisionFixture({
        id: "D502",
        node: "P1-N031",
        question: "Does the verification raise anything?",
      }),
    ],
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
  fill(selector: string, value: string): Promise<void>;
  isVisible(selector: string): Promise<boolean>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

interface AmbientElement {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  tagName: string;
  open?: boolean;
  innerHTML?: string;
  parentElement: AmbientElement | null;
}
declare const document: {
  querySelector(selector: string): AmbientElement | null;
};

async function detailsOpenAt(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel: string) => {
    const el = document.querySelector(sel);
    return !!el && el.open === true;
  }, selector);
}

async function panelContains(page: Page, needle: string): Promise<boolean> {
  return page.evaluate((text: string) => {
    const panel = document.querySelector("[data-node-panel]");
    return !!panel && (panel.innerHTML || "").indexOf(text) !== -1;
  }, needle);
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

async function isHidden(page: Page, nodeId: string): Promise<boolean> {
  return page.evaluate((id: string) => {
    const el = document.querySelector(`li[data-node="${id}"]`);
    return !!el && el.hasAttribute("data-search-hidden");
  }, nodeId);
}

async function detailsOpen(page: Page, nodeId: string): Promise<boolean> {
  return page.evaluate((id: string) => {
    const el = document.querySelector(`li[data-node="${id}"]`);
    let p = el ? el.parentElement : null;
    while (p) {
      if (p.tagName === "DETAILS" && !p.open) return false;
      p = p.parentElement;
    }
    return true;
  }, nodeId);
}

async function ownDetailsOpen(page: Page, nodeId: string): Promise<boolean> {
  return page.evaluate((id: string) => {
    const el = document.querySelector(`li[data-node="${id}"]`);
    const first = el ? el.parentElement : null; // unused, kept for shape
    void first;
    const details = el as unknown as {
      firstElementChild: { tagName: string; open?: boolean } | null;
    } | null;
    const own = details?.firstElementChild;
    return !!own && own.tagName === "DETAILS" && own.open === true;
  }, nodeId);
}

async function selectedId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const panel = document.querySelector("[data-node-panel]");
    return panel ? panel.getAttribute("data-selected") : null;
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("search-check").digest("hex");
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
      () => !!document.querySelector('li[data-node="P1-N099"]'),
      undefined,
      { timeout: 5_000 },
    );

    // The fold state before typing (criterion 3's own baseline): the
    // chain's root starts closed (the server's default, nothing here
    // needs the owner); the unrelated root is opened by hand, the way
    // an owner would have left it.
    check(
      "before typing, the chain's root starts closed",
      !(await ownDetailsOpen(page, "P1-N001")),
    );
    await page.click('li[data-node="P1-N010"] > details > summary');
    check(
      "the unrelated root is opened by hand",
      await ownDetailsOpen(page, "P1-N010"),
    );

    // 1. Typing filters the tree: every match, its whole ancestor
    // path, and nothing whose subtree holds no match.
    await page.fill("[data-search-input]", "zephyr");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N006"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the deepest match, five levels under its root, shows",
      !(await isHidden(page, "P1-N006")),
    );
    for (const id of ["P1-N001", "P1-N002", "P1-N003", "P1-N004", "P1-N005"]) {
      check(
        `the match's ancestor ${id} shows too (not a match itself, but on the path)`,
        !(await isHidden(page, id)),
      );
    }
    check(
      "a node matched only by its outcome shows, though the outcome is never printed as text",
      !(await isHidden(page, "P1-N020")),
    );
    const outcomeOnPage = await page.evaluate(
      () =>
        !(document.querySelector("[data-tree]") as unknown as {
          textContent: string;
        })!.textContent.includes("mentions zephyr"),
    );
    check(
      "the outcome's own sentence is still never shown as text in the tree",
      outcomeOnPage,
    );
    check(
      "the unrelated branch's root is hidden: its subtree holds no match",
      await isHidden(page, "P1-N010"),
    );
    check(
      "the unrelated branch's leaf is hidden too",
      await isHidden(page, "P1-N011"),
    );

    // Searching by identifier alone (criterion 1: title, identifier or
    // outcome) finds a node whose title and outcome do not carry the
    // term.
    await page.fill("[data-search-input]", "n099");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N099"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "a node matched only by its identifier shows",
      !(await isHidden(page, "P1-N099")),
    );
    check(
      "a node matching neither title, identifier nor outcome stays hidden",
      await isHidden(page, "P1-N006"),
    );

    // Back to the five-deep term, for action 2.
    await page.fill("[data-search-input]", "zephyr");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N006"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );

    // 2. The second action: clicking the matched row selects it,
    // unfolds its whole path, and opens its panel.
    await page.click('li[data-node="P1-N006"] [data-select]');
    await page.waitForFunction(
      () => {
        const panel = document.querySelector("[data-node-panel]");
        return !!panel && panel.getAttribute("data-selected") === "P1-N006";
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the click selects the matched row, five levels deep, in two actions from an empty box",
      (await selectedId(page)) === "P1-N006",
    );
    check(
      "its whole ancestor path is unfolded",
      await detailsOpen(page, "P1-N006"),
    );
    check(
      "the row stays visible after being selected",
      await page.isVisible('li[data-node="P1-N006"]'),
    );

    // 3. Clearing the box restores the fold state the owner had
    // before typing: the chain's root closes again, the unrelated
    // root (opened by hand, untouched by the search) stays open.
    await page.fill("[data-search-input]", "");
    await page.waitForFunction(
      () =>
        !document
          .querySelector('li[data-node="P1-N010"]')
          ?.hasAttribute("data-search-hidden") &&
        !document
          .querySelector('li[data-node="P1-N001"]')
          ?.hasAttribute("data-search-hidden"),
      undefined,
      { timeout: 5_000 },
    );
    check(
      "clearing the box restores the chain root's own fold: closed again",
      !(await ownDetailsOpen(page, "P1-N001")),
    );
    check(
      "the unrelated root, opened by hand before typing, is still open",
      await ownDetailsOpen(page, "P1-N010"),
    );
    check(
      "every row shows again once the box is empty",
      !(await isHidden(page, "P1-N010")) && !(await isHidden(page, "P1-N020")),
    );

    // 4. node P5-N088, criterion 1: an open decision's own id finds
    // the node that carries it.
    await page.fill("[data-search-input]", "d500");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N030"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "an open decision's id finds the node that carries it",
      !(await isHidden(page, "P1-N030")),
    );
    check("an unrelated root stays hidden", await isHidden(page, "P1-N099"));
    await page.click('li[data-node="P1-N030"] [data-select]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P1-N030"]'),
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the second action opens the panel with the open decision inside it",
      await panelContains(page, 'data-decision="D500"'),
    );

    // 5. node P5-N088, criterion 1: a closed decision's own id finds
    // and reveals it too — nothing showed one anywhere in the panel
    // before this node.
    await page.fill("[data-search-input]", "d501");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N040"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "a closed decision's id finds the node that carries it",
      !(await isHidden(page, "P1-N040")),
    );
    await page.click('li[data-node="P1-N040"] [data-select]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P1-N040"]'),
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the closed decision is inside the panel",
      await panelContains(page, 'data-decision="D501"'),
    );
    check(
      "the second action opens the closed-decisions fold the term was found behind",
      await detailsOpenAt(page, "[data-panel-decisions-closed]"),
    );

    // 6. node P5-N088, criterion 3: a hidden check node's own id, with
    // no row to click, still finds its parent, carrying the
    // verification "in sight".
    await page.fill("[data-search-input]", "p1-n031");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N030"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "a hidden check node's id finds its parent, the row it has no own",
      !(await isHidden(page, "P1-N030")),
    );
    check(
      "the check node itself never gets a row",
      (await page.evaluate(
        () => !document.querySelector('li[data-node="P1-N031"]'),
      )) === true,
    );
    check("an unrelated root stays hidden", await isHidden(page, "P1-N040"));
    await page.click('li[data-node="P1-N030"] [data-select]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P1-N030"]'),
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the parent's panel carries the verification's own anchor",
      await panelContains(page, 'data-verify-of="P1-N031"'),
    );

    // 7. node P5-N088, criterion 3: a decision on the check node
    // itself is "reached the same way" — its parent's panel, not a
    // row of the check node's own.
    await page.fill("[data-search-input]", "d502");
    await page.waitForFunction(
      () => {
        const el = document.querySelector('li[data-node="P1-N030"]');
        return !!el && !el.hasAttribute("data-search-hidden");
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "a decision on the check node finds the check's own parent",
      !(await isHidden(page, "P1-N030")),
    );
    await page.click('li[data-node="P1-N030"] [data-select]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P1-N030"]'),
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the decision on the check node is inside the parent's panel",
      await panelContains(page, 'data-decision="D502"'),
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
