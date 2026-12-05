import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * node P2-N207 — scripts/preview-smoke-env.sh reads the deployed
 * ref's own copy of scripts/smoke-test.sh for its required-variable
 * list, then fills each one from a repository variable, so
 * .github/workflows/preview.yml (always main's own copy — see that
 * file's top comment) never has to name a variable smoke-test.sh
 * newly requires.
 *
 * These tests point SMOKE_TEST_SCRIPT at a fixture file instead of
 * the real scripts/smoke-test.sh, so a fixture that adds one more
 * required variable than today's real script stands in for "a pull
 * request that makes smoke-test.sh require a new environment
 * variable" (criterion 2) without needing a second checkout.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "preview-smoke-env.sh");

const TODAYS_SMOKE_TEST = `#!/usr/bin/env bash
set -euo pipefail
: "\${SERVICE_URL:?Set SERVICE_URL to the endpoint to test.}"
: "\${AWS_REGION:?Set AWS_REGION.}"
: "\${AUTH_TOKEN_SECRET_NAME:?Set AUTH_TOKEN_SECRET_NAME.}"
: "\${VIEW_TOKEN_SECRET_NAME:?Set VIEW_TOKEN_SECRET_NAME.}"
: "\${MCP_PROJECT:?Set MCP_PROJECT.}"
`;

const WITH_A_NEW_REQUIRED_SETTING = `${TODAYS_SMOKE_TEST}: "\${SMOKE_TEST_PING_MESSAGE:?Set SMOKE_TEST_PING_MESSAGE.}"
`;

function runSmokeEnv(smokeTestContent: string, env: Record<string, string>) {
  const workDir = mkdtempSync(path.join(tmpdir(), "preview-smoke-env-test-"));
  const smokeTestPath = path.join(workDir, "smoke-test.sh");
  writeFileSync(smokeTestPath, smokeTestContent);

  const result = spawnSync("bash", [SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      SMOKE_TEST_SCRIPT: smokeTestPath,
      SERVICE_URL_VALUE: "https://preprod.example/",
      AWS_REGION_VALUE: "us-east-1",
      ALL_VARS_JSON: "{}",
      ...env,
    },
  });

  rmSync(workDir, { recursive: true, force: true });
  return result;
}

describe("scripts/preview-smoke-env.sh (node P2-N207)", () => {
  it("sets today's five required variables, from repository variables prefixed PREVIEW_", () => {
    const { status, stdout, stderr } = runSmokeEnv(TODAYS_SMOKE_TEST, {
      ALL_VARS_JSON: JSON.stringify({
        PREVIEW_AUTH_TOKEN_SECRET_NAME: "preview-auth-token",
        PREVIEW_VIEW_TOKEN_SECRET_NAME: "preview-view-token",
        PREVIEW_MCP_PROJECTS: "majodali/project-orchestrator",
      }),
    });
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toContain("SERVICE_URL=https://preprod.example/");
    expect(stdout).toContain("AWS_REGION=us-east-1");
    expect(stdout).toContain("AUTH_TOKEN_SECRET_NAME=preview-auth-token");
    expect(stdout).toContain("VIEW_TOKEN_SECRET_NAME=preview-view-token");
    // MCP_PROJECT keeps its existing, differently-named repository
    // variable (PREVIEW_MCP_PROJECTS, plural) rather than PREVIEW_MCP_PROJECT.
    expect(stdout).toContain("MCP_PROJECT=majodali/project-orchestrator");
  });

  it("picks up a newly-required variable from the deployed ref with no change to this script", () => {
    const { status, stdout, stderr } = runSmokeEnv(
      WITH_A_NEW_REQUIRED_SETTING,
      {
        ALL_VARS_JSON: JSON.stringify({
          PREVIEW_AUTH_TOKEN_SECRET_NAME: "preview-auth-token",
          PREVIEW_VIEW_TOKEN_SECRET_NAME: "preview-view-token",
          PREVIEW_MCP_PROJECTS: "majodali/project-orchestrator",
          PREVIEW_SMOKE_TEST_PING_MESSAGE: "pong",
        }),
      },
    );
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toContain("SMOKE_TEST_PING_MESSAGE=pong");
  });

  it("refuses, naming the missing repository variable, when a newly-required setting has none", () => {
    const { status, stdout, stderr } = runSmokeEnv(
      WITH_A_NEW_REQUIRED_SETTING,
      {
        ALL_VARS_JSON: JSON.stringify({
          PREVIEW_AUTH_TOKEN_SECRET_NAME: "preview-auth-token",
          PREVIEW_VIEW_TOKEN_SECRET_NAME: "preview-view-token",
          PREVIEW_MCP_PROJECTS: "majodali/project-orchestrator",
        }),
      },
    );
    expect(status).not.toBe(0);
    expect(stderr).toContain(
      'requires "SMOKE_TEST_PING_MESSAGE", and no repository variable "PREVIEW_SMOKE_TEST_PING_MESSAGE" is set',
    );
    // The names found before the missing one are still printed — this
    // script fails as soon as it hits the one it cannot fill, not
    // before — so only the still-missing one is absent from stdout.
    expect(stdout).not.toContain("SMOKE_TEST_PING_MESSAGE");
  });

  it("refuses when the smoke test script named does not exist", () => {
    const { status, stderr } = spawnSync("bash", [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        SMOKE_TEST_SCRIPT: "/does/not/exist.sh",
        SERVICE_URL_VALUE: "https://preprod.example/",
        AWS_REGION_VALUE: "us-east-1",
        ALL_VARS_JSON: "{}",
      },
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("does not exist in the deployed ref");
  });
});
