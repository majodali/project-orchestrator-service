import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { findChecks } from "../src/view/preview/runBrowserChecks.js";

/**
 * Node P5-N031: the pull-request checks run every hand-run browser
 * check under src/view/preview/ (ownerActionsCheck.ts,
 * selfUpdateCheck.ts, dependencyHighlightCheck.ts) without anyone
 * running a script by hand. This test checks the discovery rule and
 * the workflow's wiring statically; it never launches a real browser
 * or GitHub Actions run itself — the pull request's own real runs are
 * the proof of criterion 3 (docs/backlog.md names them).
 *
 * Node P5-N039: the rule's expected result is read from the folder
 * here, never written as a list of names, so a new check needs no
 * edit to this file either (docs/runbook.md, "Pull-request checks").
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const WORKFLOW = readFileSync(
  path.join(REPO_ROOT, ".github", "workflows", "checks.yml"),
  "utf-8",
);
const PREVIEW_DIR = path.join(REPO_ROOT, "src", "view", "preview");
const RUN_BROWSER_CHECKS = path.join(PREVIEW_DIR, "runBrowserChecks.ts");
const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");

function jobBlock(name: string): string {
  const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n"));
  const blocks = jobs.split(/\n(?= {2}[A-Za-z0-9_-]+:\n)/);
  const block = blocks.find((b) => new RegExp(`^ {2}${name}:\\n`).test(b));
  if (!block) throw new Error(`no job named ${name} in checks.yml`);
  return block;
}

let emptyDir: string | undefined;
afterEach(() => {
  if (emptyDir) rmSync(emptyDir, { recursive: true, force: true });
  emptyDir = undefined;
});

describe("the Browser checks job finds its checks by a stated rule", () => {
  it("picks up exactly the *Check.ts files the folder holds, naming none of them here", () => {
    const expected = readdirSync(PREVIEW_DIR)
      .filter((name) => name.endsWith("Check.ts"))
      .sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(findChecks(PREVIEW_DIR)).toEqual(expected);
  });

  it("ignores files in the directory that are not a check", () => {
    const nonChecks = readdirSync(PREVIEW_DIR).filter(
      (name) => !name.endsWith("Check.ts"),
    );
    expect(nonChecks.length).toBeGreaterThan(0);
    for (const name of nonChecks)
      expect(findChecks(PREVIEW_DIR)).not.toContain(name);
  });

  it("would pick up a new check added under the same rule, with no code change", () => {
    const checks = findChecks(PREVIEW_DIR);
    expect(checks.every((name) => name.endsWith("Check.ts"))).toBe(true);
  });

  it("fails rather than pass when the folder holds no check at all", () => {
    // A copy of the real script in an otherwise empty directory: its
    // own rule (findChecks) finds nothing there but itself, which does
    // not match *Check.ts, so this exercises the same failure path an
    // emptied src/view/preview/ would hit, with no change to the
    // script under test.
    emptyDir = mkdtempSync(path.join(tmpdir(), "browser-checks-empty-"));
    const scriptCopy = path.join(emptyDir, "runBrowserChecks.ts");
    copyFileSync(RUN_BROWSER_CHECKS, scriptCopy);

    expect(findChecks(emptyDir)).toEqual([]);

    const result = spawnSync(TSX, [scriptCopy], { encoding: "utf-8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/no browser check/);
  });
});

describe("the Browser checks job itself", () => {
  const job = jobBlock("browser-checks");

  it("is named 'Browser checks', the display name branch protection selects on", () => {
    expect(job).toContain("name: Browser checks\n");
  });

  it("carries no permissions or OIDC token of its own: it relies on the workflow-level contents: read", () => {
    expect(job).not.toMatch(/permissions:/);
    expect(job).not.toMatch(/id-token/);
    expect(WORKFLOW).toMatch(/^permissions:\n {2}contents: read\n/m);
  });

  it("runs the discovery script, not an individual check file, so new checks need no workflow edit", () => {
    expect(job).toContain("npm run view:browser-checks");
  });

  it("caches Playwright's browser download, bounding the job's added time", () => {
    expect(job).toContain("uses: actions/cache@");
    expect(job).toContain("path: ~/.cache/ms-playwright");
    expect(job).toMatch(
      /key: playwright-chromium-.*hashFiles\('package-lock\.json'\)/,
    );
  });

  it("installs Playwright's Chromium only on this job, a dev-only dependency", () => {
    expect(job).toContain("npx playwright install");
  });
});

describe("the workflow trigger and permissions are unchanged by this job", () => {
  it("still triggers on pull_request only, with no push trigger", () => {
    expect(WORKFLOW).toMatch(/^"on":\n {2}pull_request:\n/m);
  });
});
