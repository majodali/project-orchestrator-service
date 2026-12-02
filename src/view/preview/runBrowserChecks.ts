/**
 * Runs every hand-run browser check under this directory, each in its
 * own process, and fails if any of them does (node P5-N031: these
 * checks ran only by hand before this node, so a pull request that
 * broke one still passed every automated check).
 *
 *   npx tsx src/view/preview/runBrowserChecks.ts
 *
 * The rule a check is found by: every file directly in this directory
 * whose name ends in `Check.ts` (today `attentionPatchCheck.ts`
 * (node P5-N037), `changedSinceCheck.ts`,
 * `dependencyHighlightCheck.ts`, `nextAttentionCheck.ts`,
 * `ownerActionsCheck.ts`, `pullRequestCheckStateCheck.ts` (node
 * P5-N036), `selfUpdateCheck.ts` and `treeSkeletonCheck.ts`, node
 * P5-N020). A new
 * check named this way is picked up with no change here and no
 * change to `.github/workflows/checks.yml`, which runs this one
 * script (docs/runbook.md, "Pull-request checks"). This file is not
 * itself a check — it does not match its own rule — and each check
 * already serves the view it exercises from its own in-memory
 * fixture, so this script only needs to run each file and report
 * which, if any, failed.
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(DIR, "..", "..", "..", "node_modules", ".bin", "tsx");

/** Exported for test/browserChecksWorkflow.test.ts, which checks the
 * rule against the real directory without spawning any check. */
export function findChecks(dir: string = DIR): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith("Check.ts"))
    .sort();
}

function main(): void {
  const checks = findChecks();
  if (checks.length === 0) {
    console.error(`no browser check (*Check.ts) found under ${DIR}`);
    process.exitCode = 1;
    return;
  }

  const failures: string[] = [];
  for (const name of checks) {
    console.log(`\n--- ${name} ---`);
    const result = spawnSync(TSX, [path.join(DIR, name)], {
      stdio: "inherit",
    });
    if (result.status !== 0) failures.push(name);
  }

  console.log("");
  if (failures.length > 0) {
    console.error(`browser checks failed: ${failures.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log(`all ${checks.length} browser checks passed`);
  }
}

// Runs only as the entry script, not when test/browserChecksWorkflow.test.ts
// imports findChecks above.
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main();
}
