import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { FAKE_MCP_TOKEN, FAKE_VIEW_TOKEN } from "./support/view.js";
import { WRITE_CHECK_PROJECT } from "./support/smokeWriteCheckServer.js";

/**
 * `scripts/smoke-test.sh`'s fifth check (node P2-N134, criterion 4 of
 * docs/plans/p2-n025-service-state-store.md): a write against the
 * fixture project majodali/orchestrator-preview's own node, run for
 * real against a local server built from `createApp()`. A fake `aws`
 * on `PATH` answers the two Secrets Manager reads with fake tokens;
 * `curl` and `node` are the real ones. This checks the script's own
 * logic, including its failure path when the fixture does not offer
 * the step (RU-013) — not AWS's or GitHub's own behavior.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const SMOKE_SCRIPT = path.join(REPO_ROOT, "scripts", "smoke-test.sh");
const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
const SERVER = path.join(
  REPO_ROOT,
  "test",
  "support",
  "smokeWriteCheckServer.ts",
);

const FAKE_AWS = `#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *"--secret-id fake/mcp-auth-token"*) printf '%s\\n' "$FAKE_MCP_TOKEN" ;;
  *"--secret-id fake/view-token"*) printf '%s\\n' "$FAKE_VIEW_TOKEN" ;;
  *) echo "fake aws: unhandled invocation: $*" >&2; exit 1 ;;
esac
`;

let server: ChildProcess | undefined;
let binDir: string | undefined;

async function startServer(fixtureNodeStage: "identified" | "done") {
  binDir = mkdtempSync(path.join(tmpdir(), "smoke-write-check-bin-"));
  writeFileSync(path.join(binDir, "aws"), FAKE_AWS, { mode: 0o755 });
  chmodSync(path.join(binDir, "aws"), 0o755);

  server = spawn(TSX, [SERVER], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      MCP_AUTH_TOKEN: FAKE_MCP_TOKEN,
      VIEW_TOKEN: FAKE_VIEW_TOKEN,
      FIXTURE_NODE_STAGE: fixtureNodeStage,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise<string>((resolve, reject) => {
    let out = "";
    server!.stdout!.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const m = /PORT (\d+)/.exec(out);
      if (m) resolve(m[1]!);
    });
    server!.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  return `http://127.0.0.1:${port}/`;
}

afterEach(() => {
  server?.kill();
  server = undefined;
  if (binDir) rmSync(binDir, { recursive: true, force: true });
  binDir = undefined;
});

function runSmoke(baseUrl: string) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve) => {
      const child = spawn("bash", [SMOKE_SCRIPT], {
        cwd: REPO_ROOT,
        env: {
          PATH: `${binDir}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
          SERVICE_URL: baseUrl,
          AWS_REGION: "us-east-1",
          AUTH_TOKEN_SECRET_NAME: "fake/mcp-auth-token",
          VIEW_TOKEN_SECRET_NAME: "fake/view-token",
          MCP_PROJECT: WRITE_CHECK_PROJECT,
          WRITE_CHECK_PROJECT,
          FAKE_MCP_TOKEN,
          FAKE_VIEW_TOKEN,
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
      child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
      child.on("exit", (status) => resolve({ status, stdout, stderr }));
    },
  );
}

describe("scripts/smoke-test.sh — check 5, the fixture write (node P2-N134)", () => {
  it("opens P1-N002's plan step and closes the task stale, all five checks passing", async () => {
    const baseUrl = await startServer("identified");
    const result = await runSmoke(baseUrl);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Check 5/5");
    expect(result.stdout).toMatch(
      /OK — majodali\/orchestrator-preview's P1-N002 \(plan\) was exercised with a write, task T\d+, closed stale\./,
    );
    expect(result.stdout).toContain("all five checks OK");
  });

  it("prints SMOKE FAILURE naming check 5 and exits non-zero when the fixture offers no step (RU-013)", async () => {
    const baseUrl = await startServer("done");
    const result = await runSmoke(baseUrl);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("SMOKE FAILURE (check 5/5, task_open)");
    expect(result.stderr).toContain("P1-N002");
    expect(result.stderr).toContain("plan");
  });
});
