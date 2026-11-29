import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  chmodSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression test for node P2-N099, fault A: `scripts/deploy.sh` always
 * passed `--parameter-overrides ... "PreviewDeploys=${PREVIEW_DEPLOYS}"`.
 * With `PREVIEW_DEPLOYS` unset (the ordinary case for an instance with
 * no preview configured — docs/runbook.md, "Preview deployments"),
 * this built the literal argument `PreviewDeploys=`, which `sam
 * deploy`'s own argument parser refuses outright with "Invalid value
 * for '--parameter-overrides': PreviewDeploys= is not a valid format"
 * — deploy run 68 (the service's merge of #72, 2026-11-29). The fix
 * (the same pattern `scripts/deploy.sh` already uses for
 * `ViewTokenSecretName`): omit the override entirely when
 * `PREVIEW_DEPLOYS` is unset or empty, so template.yaml's own default
 * ("") applies.
 *
 * Follows deployScriptLivePinning.test.ts's pattern: fake `aws` and
 * `sam` executables on `PATH` that log every invocation, then the real
 * script run against them — this checks the *arguments* `sam deploy`
 * is actually invoked with, not AWS's or SAM's own behavior.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const DEPLOY_SCRIPT = path.join(REPO_ROOT, "scripts", "deploy.sh");

const FAKE_AWS = `#!/usr/bin/env bash
set -euo pipefail
echo "aws $*" >> "$FAKE_CALLS_LOG"
case "$1 $2" in
  "cloudformation describe-stacks")
    if [[ "$*" == *"Endpoint"* ]]; then
      echo "https://fake.execute-api.us-east-1.amazonaws.com"
      exit 0
    fi
    exit 254
    ;;
  *)
    echo "fake aws: unhandled invocation in this test: $*" >&2
    exit 1
    ;;
esac
`;

const FAKE_SAM = `#!/usr/bin/env bash
set -euo pipefail
echo "sam $*" >> "$FAKE_CALLS_LOG"
exit 0
`;

function runDeployScript(env: Record<string, string>) {
  const binDir = mkdtempSync(
    path.join(tmpdir(), "deploy-script-preview-test-bin-"),
  );
  const callsLog = path.join(binDir, "calls.log");
  writeFileSync(path.join(binDir, "aws"), FAKE_AWS, { mode: 0o755 });
  writeFileSync(path.join(binDir, "sam"), FAKE_SAM, { mode: 0o755 });
  chmodSync(path.join(binDir, "aws"), 0o755);
  chmodSync(path.join(binDir, "sam"), 0o755);

  const result = spawnSync("bash", [DEPLOY_SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      AWS_REGION: "us-east-1",
      AUTH_TOKEN_SECRET_NAME: "fake/auth-token",
      GITHUB_APP_ID: "1",
      GITHUB_APP_PRIVATE_KEY_SECRET_NAME: "fake/github-app-key",
      MCP_PROJECTS: "majodali/project-orchestrator",
      FAKE_CALLS_LOG: callsLog,
      ...env,
    },
  });

  let calls: string[];
  try {
    calls = readFileSync(callsLog, "utf-8")
      .split("\n")
      .filter((line: string) => line.length > 0);
  } catch {
    calls = [];
  }
  rmSync(binDir, { recursive: true, force: true });
  return { ...result, calls };
}

function samDeployCall(calls: string[]): string {
  const call = calls.find((c) => c.startsWith("sam deploy"));
  if (!call)
    throw new Error(`no "sam deploy" call among: ${calls.join(" | ")}`);
  return call;
}

describe("scripts/deploy.sh — the PreviewDeploys parameter override (node P2-N099, fault A)", () => {
  it("omits PreviewDeploys from sam deploy's arguments when PREVIEW_DEPLOYS is unset", () => {
    const { status, calls } = runDeployScript({});
    expect(status).toBe(0);
    const deployCall = samDeployCall(calls);
    expect(deployCall).not.toContain("PreviewDeploys");
  });

  it("omits PreviewDeploys from sam deploy's arguments when PREVIEW_DEPLOYS is empty", () => {
    const { status, calls } = runDeployScript({ PREVIEW_DEPLOYS: "" });
    expect(status).toBe(0);
    const deployCall = samDeployCall(calls);
    expect(deployCall).not.toContain("PreviewDeploys");
  });

  it("passes PreviewDeploys through unchanged when PREVIEW_DEPLOYS is set", () => {
    const value =
      "majodali/project-orchestrator-service|.github/workflows/preview.yml|https://example.execute-api.us-west-2.amazonaws.com";
    const { status, calls } = runDeployScript({ PREVIEW_DEPLOYS: value });
    expect(status).toBe(0);
    const deployCall = samDeployCall(calls);
    expect(deployCall).toContain(`PreviewDeploys=${value}`);
  });
});
