import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression test for node P2-N073's recorded-but-unfixed finding
 * from preview run 3 (2026-11-28): the gate step refused only a pull
 * request from another head repository, never one that is simply not
 * open. GitHub drops a pull request's `refs/pull/<n>/merge` ref once
 * it is merged or closed, so dispatching against a stale pull request
 * number used to fail later, at checkout, with an unrelated-looking
 * git error ("couldn't find remote ref refs/pull/68/merge") instead
 * of a clear refusal naming the state.
 *
 * This test does not call GitHub for real. It stands up a fake `gh`
 * executable on `PATH` that answers exactly the one call
 * scripts/preview-gate-check.sh makes, then runs the real script
 * against it, checking the *decision* the script makes — never
 * AWS or GitHub's own behavior.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const GATE_SCRIPT = path.join(REPO_ROOT, "scripts", "preview-gate-check.sh");
const REPO = "majodali/project-orchestrator-service";

const FAKE_GH = `#!/usr/bin/env bash
# Fake "gh" for previewGateCheck.test.ts — answers only the one
# "api .../pulls/<n> --jq ..." call scripts/preview-gate-check.sh
# makes, with the three fields the test configures, joined the same
# way the real --jq expression would. Anything else is a
# test-writing error, not a case the script should hit here.
set -euo pipefail
if [ "$1 $2" = "api repos/${REPO}/pulls/\${PR_NUMBER:-}" ]; then
  echo "\${FAKE_HEAD_REPO:-}|\${FAKE_PR_STATE:-}|\${FAKE_PR_MERGED:-false}"
  exit 0
fi
echo "fake gh: unhandled invocation in this test: $*" >&2
exit 1
`;

function runGateCheck(env: Record<string, string>) {
  const binDir = mkdtempSync(
    path.join(tmpdir(), "preview-gate-check-test-bin-"),
  );
  writeFileSync(path.join(binDir, "gh"), FAKE_GH, { mode: 0o755 });
  chmodSync(path.join(binDir, "gh"), 0o755);

  const result = spawnSync("bash", [GATE_SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      REPO,
      GH_TOKEN: "fake-token",
      ...env,
    },
  });

  rmSync(binDir, { recursive: true, force: true });
  return result;
}

describe("scripts/preview-gate-check.sh (node P2-N073)", () => {
  it("refuses a pull request whose head repository is not this one, before any output", () => {
    const { status, stdout, stderr } = runGateCheck({
      EVENT_NAME: "workflow_dispatch",
      PR_NUMBER: "68",
      FAKE_HEAD_REPO: "someone-else/fork",
      FAKE_PR_STATE: "open",
      FAKE_PR_MERGED: "false",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("head repository is 'someone-else/fork'");
    expect(stdout).toBe("");
  });

  it("refuses a merged pull request, naming that it is merged — the fault preview run 3 found", () => {
    const { status, stdout, stderr } = runGateCheck({
      EVENT_NAME: "workflow_dispatch",
      PR_NUMBER: "68",
      FAKE_HEAD_REPO: REPO,
      FAKE_PR_STATE: "closed",
      FAKE_PR_MERGED: "true",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain(
      "pull request #68 is merged; a preview deploys an open pull request",
    );
    expect(stdout).toBe("");
  });

  it("refuses a closed, unmerged pull request, naming its state", () => {
    const { status, stdout, stderr } = runGateCheck({
      EVENT_NAME: "workflow_dispatch",
      PR_NUMBER: "68",
      FAKE_HEAD_REPO: REPO,
      FAKE_PR_STATE: "closed",
      FAKE_PR_MERGED: "false",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain(
      "pull request #68 is closed; a preview deploys an open pull request",
    );
    expect(stdout).toBe("");
  });

  it("decides to deploy an open, same-repository pull request's merge ref", () => {
    const { status, stdout } = runGateCheck({
      EVENT_NAME: "workflow_dispatch",
      PR_NUMBER: "69",
      FAKE_HEAD_REPO: REPO,
      FAKE_PR_STATE: "open",
      FAKE_PR_MERGED: "false",
    });
    expect(status).toBe(0);
    expect(stdout).toContain("skip=false");
    expect(stdout).toContain("ref=refs/pull/69/merge");
    expect(stdout).toContain("label=pull request #69");
  });

  it("refuses a manual dispatch with no pull_request_number", () => {
    const { status, stderr } = runGateCheck({
      EVENT_NAME: "workflow_dispatch",
      PR_NUMBER: "",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("pull_request_number is required");
  });

  it("decides to deploy main on a schedule event, with no pull request involved", () => {
    const { status, stdout } = runGateCheck({
      EVENT_NAME: "schedule",
    });
    expect(status).toBe(0);
    expect(stdout).toContain("skip=false");
    expect(stdout).toContain("ref=refs/heads/main");
  });

  it("skips the scheduled refresh when PREVIEW_SCHEDULE_ENABLED is false", () => {
    const { status, stdout } = runGateCheck({
      EVENT_NAME: "schedule",
      PREVIEW_SCHEDULE_ENABLED: "false",
    });
    expect(status).toBe(0);
    expect(stdout.trim()).toBe("skip=true");
  });
});
