#!/usr/bin/env bash
#
# Criterion 4 of node P2-N235 (C3 of docs/specs/p2-n223-aws-operations.md
# in majodali/project-orchestrator): a step that runs on failure in
# .github/workflows/deploy.yml and preview.yml, reading the stack's
# events under the `cloudformation:DescribeStackEvents` the deploy
# roles already hold — no new AWS power — and writing the first
# `*_FAILED` event to the job summary in plain words: the logical
# resource, the status reason, the stack's own status, and whether it
# rolled back.
#
# Masks the account number the OIDC preflight's own token-claims dump
# already treats as sensitive (S-001; this node's finding 2 — a job
# summary is public where `::add-mask::` does not reach): reads the
# real account number from `aws sts get-caller-identity` and replaces
# every occurrence of it with the placeholder `<ACCOUNT_ID>` in what
# this script writes.
#
# Cannot itself fail the run (the same criterion): every AWS call
# below is guarded, and a read or a parse that fails writes a short,
# honest note to the summary instead of a stack trace, then still
# exits 0.
#
# Required environment variables:
#   STACK_NAME    The CloudFormation stack to read.
#   AWS_REGION     The region it is deployed in.
#
# Writes to $GITHUB_STEP_SUMMARY, the file GitHub Actions sets for a
# step's own job summary. Falls back to stdout when it is unset (for
# example, run by hand or under test).

set -uo pipefail

: "${STACK_NAME:?Set STACK_NAME to the CloudFormation stack to read.}"
: "${AWS_REGION:?Set AWS_REGION to the region the stack is deployed in.}"

SUMMARY_FILE="${GITHUB_STEP_SUMMARY:-/dev/stdout}"

write_summary() {
  printf '%s\n' "$1" >>"$SUMMARY_FILE"
}

# A failure to read the account number never stops this script: the
# mask below simply has nothing to replace.
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" ||
  ACCOUNT_ID=""

STACK_STATUS="$(aws cloudformation describe-stacks \
  --region "$AWS_REGION" --stack-name "$STACK_NAME" \
  --query 'Stacks[0].StackStatus' --output text 2>/dev/null)" ||
  STACK_STATUS=""

EVENTS_JSON="$(aws cloudformation describe-stack-events \
  --region "$AWS_REGION" --stack-name "$STACK_NAME" \
  --output json 2>/dev/null)" ||
  EVENTS_JSON=""

if [ -z "$EVENTS_JSON" ]; then
  write_summary "## ${STACK_NAME} — last failure"
  write_summary ""
  write_summary "Could not read the events for this stack (describe-stack-events failed)."
  exit 0
fi

TEXT="$(EVENTS_JSON="$EVENTS_JSON" STACK_STATUS="$STACK_STATUS" STACK_NAME="$STACK_NAME" node -e '
  let body;
  try {
    body = JSON.parse(process.env.EVENTS_JSON);
  } catch {
    process.exit(1);
  }
  const events = Array.isArray(body.StackEvents) ? body.StackEvents : [];
  const failed = events.find(
    (e) =>
      typeof e.ResourceStatus === "string" && e.ResourceStatus.endsWith("_FAILED"),
  );
  const stackStatus = process.env.STACK_STATUS || "(unknown)";
  const rolledBack = stackStatus.includes("ROLLBACK");
  const lines = [];
  lines.push("## " + process.env.STACK_NAME + " — last failure");
  lines.push("");
  if (failed) {
    lines.push(
      "- **Resource:** " + failed.LogicalResourceId + " (" + failed.ResourceType + ")",
    );
    lines.push("- **Status:** " + failed.ResourceStatus);
    lines.push(
      "- **Reason:** " + (failed.ResourceStatusReason || "(no reason given)"),
    );
  } else {
    lines.push("- No `*_FAILED` event was found among the events read for this stack.");
  }
  lines.push(
    "- **Stack status:** " +
      stackStatus +
      " (" +
      (rolledBack ? "rolled back" : "not rolled back") +
      ")",
  );
  process.stdout.write(lines.join("\n") + "\n");
' 2>/dev/null)" || TEXT=""

if [ -z "$TEXT" ]; then
  write_summary "## ${STACK_NAME} — last failure"
  write_summary ""
  write_summary "Could not parse the events read for this stack."
  exit 0
fi

if [ -n "$ACCOUNT_ID" ]; then
  TEXT="${TEXT//$ACCOUNT_ID/<ACCOUNT_ID>}"
fi

printf '%s' "$TEXT" >>"$SUMMARY_FILE"
exit 0
