import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FAKE_MCP_TOKEN, FAKE_VIEW_TOKEN } from "./support/view.js";

/**
 * `scripts/smoke-test.sh`'s fifth check (node P2-N134; criteria 4 and
 * 5 of node P2-N025, docs/specs/p2-n025-held-state.md "C2 — a write
 * check in the deploy"), run for real against a local server built
 * from `createApp()` over a fake repository standing in for the
 * fixture project majodali/orchestrator-preview. A fake `aws` on
 * `PATH` answers the two Secrets Manager reads with fake tokens;
 * `curl` and `node` are the real ones. This checks the script's own
 * logic; a real Deploy run's log is what shows the check passing
 * against the preprod Function URL.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const SMOKE_SCRIPT = path.join(REPO_ROOT, "scripts", "smoke-test.sh");
const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
const SERVER = path.join(REPO_ROOT, "test", "support", "smokeWriteServer.ts");

const FAKE_AWS = `#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  *"--secret-id fake/mcp-auth-token"*) printf '%s\\n' "$FAKE_MCP_TOKEN" ;;
  *"--secret-id fake/view-token"*) printf '%s\\n' "$FAKE_VIEW_TOKEN" ;;
  *) echo "fake aws: unhandled invocation: $*" >&2; exit 1 ;;
esac
`;

let server: ChildProcess;
let baseUrl: string;
let binDir: string;

beforeAll(async () => {
  binDir = mkdtempSync(path.join(tmpdir(), "smoke-write-check-bin-"));
  writeFileSync(path.join(binDir, "aws"), FAKE_AWS, { mode: 0o755 });
  chmodSync(path.join(binDir, "aws"), 0o755);

  server = spawn(TSX, [SERVER], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      MCP_AUTH_TOKEN: FAKE_MCP_TOKEN,
      VIEW_TOKEN: FAKE_VIEW_TOKEN,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise<string>((resolve, reject) => {
    let out = "";
    server.stdout!.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const m = /PORT (\d+)/.exec(out);
      if (m) resolve(m[1]!);
    });
    server.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
  baseUrl = `http://127.0.0.1:${port}/`;
}, 30_000);

afterAll(() => {
  server?.kill();
  rmSync(binDir, { recursive: true, force: true });
});

function runSmoke() {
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
          MCP_PROJECT: "majodali/orchestrator-preview",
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

describe("scripts/smoke-test.sh — check 5, a write against the fixture (node P2-N134)", () => {
  it("parses without a syntax error", () => {
    const result = spawnSync("bash", ["-n", SMOKE_SCRIPT], {
      encoding: "utf-8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("opens and closes a task against the fixture's own node, stale, and the other four checks still pass", async () => {
    const result = await runSmoke();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Check 5/5");
    expect(result.stdout).toContain(
      'OK — opened and closed T001 against majodali/orchestrator-preview\'s P1-N002 ("plan"), stale.',
    );
    expect(result.stdout).toContain("all five checks OK");
  });

  it("running the check twice converges the fixture back but for the task record", async () => {
    const first = await runSmoke();
    expect(first.status).toBe(0);
    const second = await runSmoke();
    expect(second.status).toBe(0);
    // Each run opens a new task against the same, unmoved node — the
    // task identifier keeps advancing (T002, T003, ...) across runs
    // against this one server even as the node itself converges back.
    expect(second.stdout).toMatch(
      /OK — opened and closed T\d+ against majodali\/orchestrator-preview's P1-N002 \("plan"\), stale\./,
    );
  });
});

describe("scripts/smoke-test.sh — check 5 fails naming the node and step it expected (RU-013)", () => {
  let failServer: ChildProcess;
  let failBaseUrl: string;
  let failBinDir: string;

  beforeAll(async () => {
    failBinDir = mkdtempSync(
      path.join(tmpdir(), "smoke-write-check-fail-bin-"),
    );
    writeFileSync(path.join(failBinDir, "aws"), FAKE_AWS, { mode: 0o755 });
    chmodSync(path.join(failBinDir, "aws"), 0o755);

    // `P1-N002` at `planned` offers `specify`, not the `plan` the
    // check expects — the fixture not offering the step it names.
    failServer = spawn(TSX, [SERVER], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        MCP_AUTH_TOKEN: FAKE_MCP_TOKEN,
        VIEW_TOKEN: FAKE_VIEW_TOKEN,
        FIXTURE_NODE_STAGE: "planned",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const port = await new Promise<string>((resolve, reject) => {
      let out = "";
      failServer.stdout!.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        const m = /PORT (\d+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      failServer.on("exit", (code) =>
        reject(new Error(`server exited ${code}`)),
      );
    });
    failBaseUrl = `http://127.0.0.1:${port}/`;
  }, 30_000);

  afterAll(() => {
    failServer?.kill();
    rmSync(failBinDir, { recursive: true, force: true });
  });

  it("prints SMOKE FAILURE naming check 5, the node and the step, and exits non-zero", async () => {
    const result = await new Promise<{
      status: number | null;
      stdout: string;
      stderr: string;
    }>((resolve) => {
      const child = spawn("bash", [SMOKE_SCRIPT], {
        cwd: REPO_ROOT,
        env: {
          PATH: `${failBinDir}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
          SERVICE_URL: failBaseUrl,
          AWS_REGION: "us-east-1",
          AUTH_TOKEN_SECRET_NAME: "fake/mcp-auth-token",
          VIEW_TOKEN_SECRET_NAME: "fake/view-token",
          MCP_PROJECT: "majodali/orchestrator-preview",
          FAKE_MCP_TOKEN,
          FAKE_VIEW_TOKEN,
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
      child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
      child.on("exit", (status) => resolve({ status, stdout, stderr }));
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("SMOKE FAILURE (check 5/5, task_open)");
    expect(result.stderr).toContain("P1-N002");
    expect(result.stderr).toContain('"plan"');
  });
});
