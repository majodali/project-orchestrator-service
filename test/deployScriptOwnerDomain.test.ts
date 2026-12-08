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
 * The owner's custom domain (node P2-N290): `DomainName` and
 * `HostedZoneId` are `scripts/deploy.sh`'s two new optional overrides,
 * in the same omit-when-unset form `HELD_STATE` already uses
 * (test/deployScriptHeldState.test.ts) — `sam deploy
 * --parameter-overrides` refuses an empty-valued override outright,
 * so an unset or empty `DOMAIN_NAME` / `HOSTED_ZONE_ID` must omit it,
 * leaving template.yaml's own defaults ("") in place and the
 * `HasDomain` condition false. The second half checks that condition's
 * own side: each of the four resources it gates carries
 * `Condition: HasDomain` in template.yaml.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const DEPLOY_SCRIPT = path.join(REPO_ROOT, "scripts", "deploy.sh");
const TEMPLATE = readFileSync(path.join(REPO_ROOT, "template.yaml"), "utf-8");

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
    path.join(tmpdir(), "deploy-script-owner-domain-test-bin-"),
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

describe("scripts/deploy.sh — the DomainName / HostedZoneId parameter overrides (node P2-N290)", () => {
  it("omits DomainName and HostedZoneId when DOMAIN_NAME and HOSTED_ZONE_ID are unset", () => {
    const { status, calls } = runDeployScript({});
    expect(status).toBe(0);
    const call = samDeployCall(calls);
    expect(call).not.toContain("DomainName");
    expect(call).not.toContain("HostedZoneId");
  });

  it("omits DomainName and HostedZoneId when they are set empty", () => {
    const { status, calls } = runDeployScript({
      DOMAIN_NAME: "",
      HOSTED_ZONE_ID: "",
    });
    expect(status).toBe(0);
    const call = samDeployCall(calls);
    expect(call).not.toContain("DomainName");
    expect(call).not.toContain("HostedZoneId");
  });

  it("passes DomainName and HostedZoneId through unchanged when set", () => {
    const { status, calls } = runDeployScript({
      DOMAIN_NAME: "orchestrator.collab-build.net",
      HOSTED_ZONE_ID: "Z1EXAMPLE",
    });
    expect(status).toBe(0);
    const call = samDeployCall(calls);
    expect(call).toContain("DomainName=orchestrator.collab-build.net");
    expect(call).toContain("HostedZoneId=Z1EXAMPLE");
  });
});

describe("template.yaml — the four domain resources all carry Condition: HasDomain (node P2-N290)", () => {
  const resourceIds = [
    "ServiceCertificate",
    "ServiceDomainName",
    "ServiceDomainApiMapping",
    "ServiceDomainAliasRecord",
  ];

  for (const id of resourceIds) {
    it(id, () => {
      const start = TEMPLATE.indexOf(`\n  ${id}:\n`);
      expect(start, `template.yaml has no top-level resource ${id}`).not.toBe(
        -1,
      );
      // The resource's own block runs until the next line at the same,
      // two-space resource-name indentation (or end of file).
      const rest = TEMPLATE.slice(start + 1);
      const nextSiblingMatch = rest
        .slice(`  ${id}:\n`.length)
        .match(/\n {2}\S.*:\n/);
      const block = nextSiblingMatch
        ? rest.slice(0, `  ${id}:\n`.length + nextSiblingMatch.index!)
        : rest;
      expect(
        block,
        `${id}'s own block in template.yaml does not carry "Condition: HasDomain"`,
      ).toMatch(/\n\s{4}Condition:\s*HasDomain\b/);
    });
  }
});
