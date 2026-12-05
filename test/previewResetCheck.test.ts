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
import path, { dirname } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `scripts/preview-reset.sh`: node P2-N196, criterion 12. Like
 * test/previewFiredForCheck.test.ts, this does not call AWS or the
 * network — it stands up fake `aws` and `curl` executables on `PATH`
 * answering exactly the calls the script makes, then runs the real
 * script against them.
 */

const NODE_BIN_DIR = dirname(process.execPath);
const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const RESET_SCRIPT = path.join(REPO_ROOT, "scripts", "preview-reset.sh");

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
# The request body (-d "...") is the last argument; save it so the
# test can confirm project_reset was called with the reset file's own
# text and the project under MCP_PROJECT, never a hardcoded repository.
echo "\${!#}" > "$FAKE_REQUEST_BODY"
echo "\${FAKE_RESPONSE:-}"
`;

function runScript(env: Record<string, string>) {
  const binDir = mkdtempSync(path.join(tmpdir(), "preview-reset-test-bin-"));
  const callsLog = path.join(binDir, "calls.log");
  const requestBody = path.join(binDir, "request-body.json");
  writeFileSync(path.join(binDir, "aws"), FAKE_AWS, { mode: 0o755 });
  writeFileSync(path.join(binDir, "curl"), FAKE_CURL, { mode: 0o755 });
  chmodSync(path.join(binDir, "aws"), 0o755);
  chmodSync(path.join(binDir, "curl"), 0o755);

  const result = spawnSync("bash", [RESET_SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env: {
      PATH: `${binDir}:${NODE_BIN_DIR}:/usr/bin:/bin`,
      ENDPOINT: "https://fake.execute-api.us-west-2.amazonaws.com",
      AWS_REGION: "us-west-2",
      AUTH_TOKEN_SECRET_NAME: "fake/auth-token",
      MCP_PROJECT: "majodali/orchestrator-preview",
      FAKE_CALLS_LOG: callsLog,
      FAKE_REQUEST_BODY: requestBody,
      ...env,
    },
  });

  let requestBodyText: string;
  try {
    requestBodyText = readFileSync(requestBody, "utf-8");
  } catch {
    requestBodyText = "";
  }
  rmSync(binDir, { recursive: true, force: true });
  return { ...result, requestBodyText };
}

describe("scripts/preview-reset.sh (node P2-N196, criterion 12)", () => {
  it("parses without a syntax error", () => {
    const result = spawnSync("bash", ["-n", RESET_SCRIPT], {
      encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("calls project_reset with the reset file's own text and the configured project, and passes when it answers committed", () => {
    const { status, stdout, requestBodyText } = runScript({
      FAKE_RESPONSE: JSON.stringify({
        result: { structuredContent: { committed: true } },
      }),
    });
    expect(status).toBe(0);
    expect(stdout).toContain("was reset to scripts/preview-reset-state.json");

    const body = JSON.parse(requestBodyText) as {
      params: { name: string; arguments: Record<string, unknown> };
    };
    expect(body.params.name).toBe("project_reset");
    expect(body.params.arguments.repository).toBe(
      "majodali/orchestrator-preview",
    );
    expect(typeof body.params.arguments.state).toBe("string");
    expect((body.params.arguments.state as string).length).toBeGreaterThan(0);
    // Never the bearer token.
    expect(JSON.stringify(body)).not.toContain("fake-token");
  });

  it("fails when project_reset does not answer committed: true", () => {
    const { status, stderr } = runScript({
      FAKE_RESPONSE: JSON.stringify({
        result: { structuredContent: { committed: false } },
      }),
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("did not answer committed");
  });

  it("fails when the response carries no usable structuredContent", () => {
    const { status, stderr } = runScript({ FAKE_RESPONSE: "not json" });
    expect(status).not.toBe(0);
    expect(stderr).toContain("did not answer committed");
  });

  it("never writes the bearer token to its own output", () => {
    const { stdout, stderr } = runScript({
      FAKE_TOKEN: "super-secret-token",
      FAKE_RESPONSE: JSON.stringify({
        result: { structuredContent: { committed: true } },
      }),
    });
    expect(stdout).not.toContain("super-secret-token");
    expect(stderr).not.toContain("super-secret-token");
  });
});
