/**
 * The preview's default fixture directory: the coordinating
 * repository's state file at commit f2c9d46, the fixture the view's
 * tests hold under `test/fixtures/`. It is copied to its repository
 * path under `.preview/<short sha>/`, which is gitignored, so
 * `VIEW_FIXTURE_DIR` can point at it. The SHA is the commit's own, so
 * document links on the preview open the real files on GitHub.
 *
 * Refreshed by node P5-N063 (C1 of the view's redesign, P5-N050) from
 * the earlier commit d4cbb7e (0 open decisions, 0 parked nodes, which
 * left C1.6 and the later parked filter nothing of their own to
 * exercise, the specification's "How a criterion is decided"): this
 * commit carries 5 open decisions and 1 parked node (P3-N020), over
 * 175 nodes, 129 shown as rows in the tree (128 work nodes plus one
 * in-flight check node). `test/fixtures/state.d4cbb7e.json` stays, for
 * the unit tests that still read it through
 * `test/support/fixturesd4cbb7e.ts`, unrelated to this preview tool.
 */

import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

export const FIXTURE_SET_SHA = "f2c9d46a392054ccf311e0699d3407143ca77133";

/** Fixture file under `test/fixtures/` → its repository path. */
const FIXTURE_SET: ReadonlyArray<readonly [string, string]> = [
  ["state.f2c9d46.json", "orchestration/state.json"],
];

/** Writes the fixture set to `.preview/<short sha>/` and answers its
 * path. */
export function assembleFixtureSet(): { dir: string; sha: string } {
  const dir = path.join(REPO_ROOT, ".preview", FIXTURE_SET_SHA.slice(0, 7));
  for (const [fixture, repoPath] of FIXTURE_SET) {
    const target = path.join(dir, repoPath);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(REPO_ROOT, "test", "fixtures", fixture), target);
  }
  return { dir, sha: FIXTURE_SET_SHA };
}
