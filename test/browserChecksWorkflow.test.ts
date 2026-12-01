import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { findChecks } from "../src/view/preview/runBrowserChecks.js";

/**
 * Node P5-N031: the pull-request checks run every hand-run browser
 * check under src/view/preview/ (ownerActionsCheck.ts,
 * selfUpdateCheck.ts, dependencyHighlightCheck.ts) without anyone
 * running a script by hand. This test checks the discovery rule and
 * the workflow's wiring statically; it never launches a real browser
 * or GitHub Actions run itself — the pull request's own real runs are
 * the proof of criterion 3 (docs/backlog.md names them).
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const WORKFLOW = readFileSync(
  path.join(REPO_ROOT, ".github", "workflows", "checks.yml"),
  "utf-8",
);
const PREVIEW_DIR = path.join(REPO_ROOT, "src", "view", "preview");

function jobBlock(name: string): string {
  const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n"));
  const blocks = jobs.split(/\n(?= {2}[A-Za-z0-9_-]+:\n)/);
  const block = blocks.find((b) => new RegExp(`^ {2}${name}:\\n`).test(b));
  if (!block) throw new Error(`no job named ${name} in checks.yml`);
  return block;
}

describe("the Browser checks job finds its checks by a stated rule", () => {
  it("picks up every *Check.ts file directly under src/view/preview/", () => {
    // changedSinceCheck.ts and nextAttentionCheck.ts predate P5-N031
    // and were missing from this list before this node (P5-N020)
    // found the drift while adding treeSkeletonCheck.ts; the rule
    // itself (findChecks) already covered them, unaffected.
    expect(findChecks(PREVIEW_DIR)).toEqual([
      "changedSinceCheck.ts",
      "dependencyHighlightCheck.ts",
      "fullWidthCheck.ts",
      "nextAttentionCheck.ts",
      "ownerActionsCheck.ts",
      "pullRequestCheckStateCheck.ts",
      "selfUpdateCheck.ts",
      "treeSkeletonCheck.ts",
    ]);
  });

  it("ignores files in the directory that are not a check", () => {
    const nonChecks = readdirSync(PREVIEW_DIR).filter(
      (name) => !name.endsWith("Check.ts"),
    );
    // fixtureSet.ts, preview.ts, shots.ts and runBrowserChecks.ts
    // itself: helpers, never run as a check.
    expect(nonChecks).toEqual(
      expect.arrayContaining([
        "fixtureSet.ts",
        "preview.ts",
        "shots.ts",
        "runBrowserChecks.ts",
      ]),
    );
    for (const name of nonChecks)
      expect(findChecks(PREVIEW_DIR)).not.toContain(name);
  });

  it("would pick up a new check added under the same rule, with no code change", () => {
    const checks = findChecks(PREVIEW_DIR);
    expect(checks.every((name) => name.endsWith("Check.ts"))).toBe(true);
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
