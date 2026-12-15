import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { dirname } from "node:path";
import { describe, expect, it } from "vitest";

const NODE_BIN_DIR = dirname(process.execPath);

/**
 * Regression test for node P2-N073: preview deploy run 13
 * (dispatched against pull request #71, 2026-11-29) failed at this
 * script with "line 44: BASE_URL: unbound variable", even though
 * BASE_URL is assigned a few lines later. The cause was a bash
 * parser quirk, not a logic bug: inside `${VAR:?word}`, bash matches
 * quote characters in `word` on their own, ignoring the surrounding
 * double quotes. Line 44's message contained an apostrophe
 * ("the stack's API Gateway base URL") with no second one nearby to
 * close it, so bash's scan for a matching `'` swallowed everything up
 * to the next one it found — the `-w '%{http_code}'` on the /health
 * curl call, many lines later — as inert quoted text. That silently
 * skipped the real `BASE_URL="${ENDPOINT%/}"` assignment (and the
 * bearer-token read) entirely, so the first later reference to
 * BASE_URL found it unset.
 *
 * This test does not call AWS or the network. It stands up fake
 * `aws` and `curl` executables on `PATH` that answer exactly the
 * calls this script makes, then runs the real script against them —
 * the same approach test/deployScriptLivePinning.test.ts uses for
 * scripts/deploy.sh.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const CHECK_SCRIPT = path.join(
  REPO_ROOT,
  "scripts",
  "preview-endpoint-check.sh",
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
is_post=false
for arg in "$@"; do
  if [ "$arg" = "POST" ]; then
    is_post=true
  fi
done
if [ "$is_post" = "true" ]; then
  echo "\${FAKE_IDENTITY_RESPONSE:-}"
  exit 0
fi
url="\${@: -1}"
case "$url" in
  */health)
    echo -n "\${FAKE_HEALTH_STATUS:-200}"
    ;;
  *)
    header_file=""
    for ((i = 1; i <= $#; i++)); do
      arg="\${!i}"
      if [ "$arg" = "-D" ]; then
        j=$((i + 1))
        header_file="\${!j}"
      fi
    done
    if [ -n "$header_file" ]; then
      printf 'HTTP/1.1 %s Found\\r\\nLocation: %s\\r\\n\\r\\n' \\
        "\${FAKE_ROOT_STATUS:-302}" "\${FAKE_ROOT_LOCATION:-/view}" \\
        > "$header_file"
    fi
    echo -n "\${FAKE_ROOT_STATUS:-302}"
    ;;
esac
`;

function runCheck(env: Record<string, string>) {
  const binDir = mkdtempSync(
    path.join(tmpdir(), "preview-endpoint-check-test-bin-"),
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
      EXPECTED_COMMIT: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      FAKE_CALLS_LOG: callsLog,
      ...env,
    },
  });

  rmSync(binDir, { recursive: true, force: true });
  return result;
}

describe("scripts/preview-endpoint-check.sh (node P2-N073)", () => {
  it("parses without a syntax error — a bare `bash -n` guard for the quote-matching regression", () => {
    const result = spawnSync("bash", ["-n", CHECK_SCRIPT], {
      encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("reaches and evaluates BASE_URL, instead of reporting it unbound", () => {
    const { stderr } = runCheck({
      FAKE_IDENTITY_RESPONSE: JSON.stringify({
        result: {
          structuredContent: {
            commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        },
      }),
    });
    expect(stderr).not.toContain("unbound variable");
  });

  it("passes both checks when /health is 200 and service_identity answers the expected commit", () => {
    const { status, stdout } = runCheck({
      FAKE_IDENTITY_RESPONSE: JSON.stringify({
        result: {
          structuredContent: {
            commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        },
      }),
    });
    expect(status).toBe(0);
    expect(stdout).toContain(
      "/health returned 200 through the API Gateway endpoint",
    );
    expect(stdout).toContain(
      "answered service_identity at commit deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    );
  });

  it("fails when /health does not return 200", () => {
    const { status, stderr } = runCheck({ FAKE_HEALTH_STATUS: "503" });
    expect(status).not.toBe(0);
    expect(stderr).toContain("GET");
    expect(stderr).toContain("returned 503");
  });

  it("fails when service_identity answers a different commit than expected", () => {
    const { status, stderr } = runCheck({
      FAKE_IDENTITY_RESPONSE: JSON.stringify({
        result: { structuredContent: { commit: "0000000000000000" } },
      }),
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("answered commit 0000000000000000");
  });

  it("passes the root check when / answers 302 with Location: /view (node P2-N309)", () => {
    const { status, stdout } = runCheck({
      FAKE_IDENTITY_RESPONSE: JSON.stringify({
        result: {
          structuredContent: {
            commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        },
      }),
    });
    expect(status).toBe(0);
    expect(stdout).toContain(
      "/ returned 302 with Location: /view through the API Gateway endpoint",
    );
  });

  it("fails when / does not return 302 (node P2-N309)", () => {
    const { status, stderr } = runCheck({
      FAKE_IDENTITY_RESPONSE: JSON.stringify({
        result: {
          structuredContent: {
            commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        },
      }),
      FAKE_ROOT_STATUS: "200",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("GET");
    expect(stderr).toContain("returned 200, expected 302");
  });

  it("fails when / returns 302 but Location is not /view (node P2-N309)", () => {
    const { status, stderr } = runCheck({
      FAKE_IDENTITY_RESPONSE: JSON.stringify({
        result: {
          structuredContent: {
            commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        },
      }),
      FAKE_ROOT_LOCATION: "https://orchestrator.collab-build.net/view",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain(
      "Location: https://orchestrator.collab-build.net/view, expected /view",
    );
  });
});
