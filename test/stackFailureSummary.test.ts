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
 * scripts/stack-failure-summary.sh (node P2-N235, C3 of
 * docs/specs/p2-n223-aws-operations.md in the coordinating
 * repository, criterion 4): the step .github/workflows/deploy.yml and
 * preview.yml run on failure, writing the stack's first `*_FAILED`
 * event to the job summary in plain words and masking the account
 * number. Follows test/previewEndpointCheck.test.ts's pattern: fake
 * `aws` executables on `PATH` that answer exactly the calls this
 * script makes, then the real script run against them.
 */

const NODE_BIN_DIR = dirname(process.execPath);
const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "stack-failure-summary.sh");

const ACCOUNT_ID = "123456789012";

const EVENTS_WITH_FAILURE = {
  StackEvents: [
    {
      LogicalResourceId: "project-orchestrator-service",
      ResourceType: "AWS::CloudFormation::Stack",
      ResourceStatus: "UPDATE_ROLLBACK_COMPLETE",
      ResourceStatusReason: null,
    },
    {
      LogicalResourceId: "PlanStateBucket",
      ResourceType: "AWS::S3::Bucket",
      ResourceStatus: "CREATE_FAILED",
      ResourceStatusReason: `User: arn:aws:sts::${ACCOUNT_ID}:assumed-role/x is not authorized to perform: s3:CreateBucket`,
    },
  ],
};

function fakeAws(opts: {
  stackStatus?: string;
  eventsJson?: unknown;
  failCallerIdentity?: boolean;
  failDescribeStacks?: boolean;
  failDescribeEvents?: boolean;
}): string {
  const stackStatus = opts.stackStatus ?? "UPDATE_ROLLBACK_COMPLETE";
  const eventsJson = JSON.stringify(opts.eventsJson ?? EVENTS_WITH_FAILURE);
  return `#!/usr/bin/env bash
set -euo pipefail
echo "aws $*" >> "$FAKE_CALLS_LOG"
if [ "$1 $2" = "sts get-caller-identity" ]; then
  if [ "${opts.failCallerIdentity ? "1" : "0"}" = "1" ]; then exit 1; fi
  echo "${ACCOUNT_ID}"
  exit 0
fi
if [ "$1 $2" = "cloudformation describe-stacks" ]; then
  if [ "${opts.failDescribeStacks ? "1" : "0"}" = "1" ]; then exit 1; fi
  echo "${stackStatus}"
  exit 0
fi
if [ "$1 $2" = "cloudformation describe-stack-events" ]; then
  if [ "${opts.failDescribeEvents ? "1" : "0"}" = "1" ]; then exit 1; fi
  cat <<'EVENTSJSON'
${eventsJson}
EVENTSJSON
  exit 0
fi
echo "fake aws: unhandled invocation in this test: $*" >&2
exit 1
`;
}

function run(
  awsScript: string,
  env: Record<string, string> = {},
): { status: number | null; summary: string; stderr: string } {
  const binDir = mkdtempSync(
    path.join(tmpdir(), "stack-failure-summary-test-bin-"),
  );
  const callsLog = path.join(binDir, "calls.log");
  const summaryFile = path.join(binDir, "summary.md");
  writeFileSync(path.join(binDir, "aws"), awsScript, { mode: 0o755 });
  chmodSync(path.join(binDir, "aws"), 0o755);

  const result = spawnSync("bash", [SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env: {
      PATH: `${binDir}:${NODE_BIN_DIR}:/usr/bin:/bin`,
      STACK_NAME: "project-orchestrator-service",
      AWS_REGION: "us-west-2",
      GITHUB_STEP_SUMMARY: summaryFile,
      FAKE_CALLS_LOG: callsLog,
      ...env,
    },
  });

  let summary = "";
  try {
    summary = readFileSync(summaryFile, "utf-8");
  } catch {
    // Not written at all: summary stays "".
  }
  rmSync(binDir, { recursive: true, force: true });
  return { status: result.status, summary, stderr: result.stderr };
}

describe("scripts/stack-failure-summary.sh (node P2-N235)", () => {
  it("parses without a syntax error", () => {
    const result = spawnSync("bash", ["-n", SCRIPT], { encoding: "utf-8" });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("writes the failed resource, its reason, and the stack's rollback status, in plain words", () => {
    const { status, summary } = run(fakeAws({}));
    expect(status).toBe(0);
    expect(summary).toContain("PlanStateBucket");
    expect(summary).toContain("AWS::S3::Bucket");
    expect(summary).toContain("CREATE_FAILED");
    expect(summary).toContain("is not authorized to perform: s3:CreateBucket");
    expect(summary).toContain("UPDATE_ROLLBACK_COMPLETE");
    expect(summary).toContain("rolled back");
  });

  it("replaces the account number with <ACCOUNT_ID> everywhere it appears", () => {
    const { summary } = run(fakeAws({}));
    expect(summary).not.toContain(ACCOUNT_ID);
    expect(summary).toContain("<ACCOUNT_ID>");
  });

  it("says a stack that did not roll back did not roll back", () => {
    const { summary } = run(
      fakeAws({
        stackStatus: "UPDATE_COMPLETE",
        eventsJson: {
          StackEvents: [
            {
              LogicalResourceId: "project-orchestrator-service",
              ResourceType: "AWS::CloudFormation::Stack",
              ResourceStatus: "UPDATE_COMPLETE",
              ResourceStatusReason: null,
            },
          ],
        },
      }),
    );
    expect(summary).toContain("No `*_FAILED` event");
    expect(summary).toContain("UPDATE_COMPLETE");
    expect(summary).toContain("not rolled back");
  });

  it("never fails the run when describe-stack-events itself fails", () => {
    const { status, summary } = run(fakeAws({ failDescribeEvents: true }));
    expect(status).toBe(0);
    expect(summary).toContain("Could not read the events for this stack");
  });

  it("never fails the run when get-caller-identity fails — nothing left to mask", () => {
    const { status, summary } = run(fakeAws({ failCallerIdentity: true }));
    expect(status).toBe(0);
    expect(summary).toContain("PlanStateBucket");
  });

  it("never fails the run when describe-stacks fails — reports an unknown stack status", () => {
    const { status, summary } = run(fakeAws({ failDescribeStacks: true }));
    expect(status).toBe(0);
    expect(summary).toContain("(unknown)");
  });

  it("never fails the run on unparsable events JSON", () => {
    const binDir = mkdtempSync(
      path.join(tmpdir(), "stack-failure-summary-test-bin-"),
    );
    const awsScript = `#!/usr/bin/env bash
set -euo pipefail
if [ "$1 $2" = "sts get-caller-identity" ]; then echo "${ACCOUNT_ID}"; exit 0; fi
if [ "$1 $2" = "cloudformation describe-stacks" ]; then echo "UPDATE_ROLLBACK_COMPLETE"; exit 0; fi
if [ "$1 $2" = "cloudformation describe-stack-events" ]; then echo "not json"; exit 0; fi
exit 1
`;
    writeFileSync(path.join(binDir, "aws"), awsScript, { mode: 0o755 });
    chmodSync(path.join(binDir, "aws"), 0o755);
    const summaryFile = path.join(binDir, "summary.md");
    const result = spawnSync("bash", [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
      env: {
        PATH: `${binDir}:${NODE_BIN_DIR}:/usr/bin:/bin`,
        STACK_NAME: "project-orchestrator-service",
        AWS_REGION: "us-west-2",
        GITHUB_STEP_SUMMARY: summaryFile,
      },
    });
    let summary = "";
    try {
      summary = readFileSync(summaryFile, "utf-8");
    } catch {
      // Not written at all: summary stays "".
    }
    rmSync(binDir, { recursive: true, force: true });
    expect(result.status).toBe(0);
    expect(summary).toContain("Could not parse the events read for this stack");
  });
});
