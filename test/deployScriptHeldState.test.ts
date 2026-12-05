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
 * `scripts/deploy.sh`'s `HeldState` parameter override (node P2-N025,
 * C4; P2-N190): the same omit-when-unset pattern `PreviewDeploys`
 * already uses (node P2-N099, fault A; test/deployScriptPreviewDeploys.test.ts),
 * for the same reason — `sam deploy --parameter-overrides` refuses an
 * empty-valued override outright, so an unset or empty `HELD_STATE`
 * must omit it, leaving template.yaml's own default ("off") in
 * place.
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
    path.join(tmpdir(), "deploy-script-held-state-test-bin-"),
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

describe("scripts/deploy.sh — the HeldState parameter override (node P2-N190)", () => {
  it("omits HeldState from sam deploy's arguments when HELD_STATE is unset", () => {
    const { status, calls } = runDeployScript({});
    expect(status).toBe(0);
    expect(samDeployCall(calls)).not.toContain("HeldState");
  });

  it("omits HeldState from sam deploy's arguments when HELD_STATE is empty", () => {
    const { status, calls } = runDeployScript({ HELD_STATE: "" });
    expect(status).toBe(0);
    expect(samDeployCall(calls)).not.toContain("HeldState");
  });

  it("passes HeldState through unchanged when HELD_STATE is set", () => {
    const { status, calls } = runDeployScript({ HELD_STATE: "mirror" });
    expect(status).toBe(0);
    expect(samDeployCall(calls)).toContain("HeldState=mirror");
  });
});
