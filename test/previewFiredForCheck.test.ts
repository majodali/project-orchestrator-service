import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { dirname } from "node:path";
import { describe, expect, it } from "vitest";

const NODE_BIN_DIR = dirname(process.execPath);

/**
 * `scripts/preview-firedfor-check.sh`: node P2-N122, criterion 13's
 * unmatched half (D325, option B). Like
 * test/previewEndpointCheck.test.ts for the endpoint check, this does
 * not call AWS or the network — it stands up fake `aws` and `curl`
 * executables on `PATH` answering exactly the calls the script makes,
 * then runs the real script against them.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const CHECK_SCRIPT = path.join(
  REPO_ROOT,
  "scripts",
  "preview-firedfor-check.sh",
);

const FAKE_AWS = `#!/usr/bin/env bash
set -euo pipefail
echo "aws $*" >> "$FAKE_CALLS_LOG"
case "$1 $2" in
  "secretsmanager get-secret-value")
    echo "\${FAKE_TOKEN:-fake-token}"
    ;;
  *)
    echo "fake aws: unhandled invocation in this test: $*" >&2
    exit 1
    ;;
esac
`;

const FAKE_CURL = `#!/usr/bin/env bash
set -euo pipefail
echo "curl $*" >> "$FAKE_CALLS_LOG"
echo "\${FAKE_RESPONSE:-}"
`;

function runCheck(env: Record<string, string>) {
  const binDir = mkdtempSync(
    path.join(tmpdir(), "preview-firedfor-check-test-bin-"),
  );
  const callsLog = path.join(binDir, "calls.log");
  writeFileSync(path.join(binDir, "aws"), FAKE_AWS, { mode: 0o755 });
  writeFileSync(path.join(binDir, "curl"), FAKE_CURL, { mode: 0o755 });
  chmodSync(path.join(binDir, "aws"), 0o755);
  chmodSync(path.join(binDir, "curl"), 0o755);

  const result = spawnSync("bash", [CHECK_SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env: {
      PATH: `${binDir}:${NODE_BIN_DIR}:/usr/bin:/bin`,
      ENDPOINT: "https://fake.execute-api.us-west-2.amazonaws.com",
      AWS_REGION: "us-west-2",
      AUTH_TOKEN_SECRET_NAME: "fake/auth-token",
      MCP_PROJECT: "majodali/orchestrator-preview",
      FAKE_CALLS_LOG: callsLog,
      ...env,
    },
  });

  rmSync(binDir, { recursive: true, force: true });
  return result;
}

describe("scripts/preview-firedfor-check.sh (node P2-N122, criterion 13)", () => {
  it("parses without a syntax error", () => {
    const result = spawnSync("bash", ["-n", CHECK_SCRIPT], {
      encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("passes when task_next omits firedFor for the unmatched session", () => {
    const { status, stdout } = runCheck({
      FAKE_RESPONSE: JSON.stringify({
        result: { structuredContent: { next: null, candidates: [] } },
      }),
    });
    expect(status).toBe(0);
    expect(stdout).toContain("task_next omitted firedFor");
  });

  it("fails when task_next answers firedFor for the unmatched session", () => {
    const { status, stderr } = runCheck({
      FAKE_RESPONSE: JSON.stringify({
        result: {
          structuredContent: {
            firedFor: {
              node: "P1-N001",
              step: "execute",
              firedAt: "2026-10-30T10:00:00Z",
              status: "offered",
            },
          },
        },
      }),
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("expected it omitted");
  });

  it("fails when the response carries no usable structuredContent", () => {
    const { status, stderr } = runCheck({ FAKE_RESPONSE: "not json" });
    expect(status).not.toBe(0);
    expect(stderr).toContain("did not answer a usable structuredContent");
  });
});
