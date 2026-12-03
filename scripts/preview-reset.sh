#!/usr/bin/env bash
#
# Criterion 12 of node P2-N196 (docs/specs/p2-n121-preview-reservation.md,
# majodali/project-orchestrator): after every preview deploy, calls
# `project_reset` against the preview's own endpoint so the fixture
# project, majodali/orchestrator-preview, ends the run at its reset
# state — scripts/preview-reset-state.json, beside this script —
# instead of whatever a previous exercise left it at (D293's repair by
# hand, repaired by the run).
#
# .github/workflows/preview.yml runs this after `live` is promoted and
# after the endpoint and firedFor checks (F7 of the specification): a
# reset posted before `live` serves the new commit would be answered
# by the version still being replaced, and a reset posted before the
# other two checks could mask a routing or firedFor fault behind an
# unrelated failure here instead.
#
# Required environment variables:
#   ENDPOINT                 The API Gateway base URL (the stack's
#                             `Endpoint` output; no stage segment, no
#                             trailing slash).
#   AWS_REGION                The region the bearer-token secret lives
#                             in.
#   AUTH_TOKEN_SECRET_NAME    Name (not ARN) of the Secrets Manager
#                             secret holding the bearer token, read
#                             here at run time, as
#                             scripts/preview-endpoint-check.sh does —
#                             never a new Actions secret (I6), and no
#                             token value reaches a log line, an
#                             answer or the journal.
#   MCP_PROJECT                The "<owner>/<repo>" this check calls at
#                             /mcp/<owner>/<repo> (D150: the preview's
#                             own fixture project) — the same value
#                             passed to `project_reset`'s own
#                             `repository`.
#
# AWS credentials come from whatever the caller already has configured
# (the preview deploy role's OIDC session in CI) — this script does
# not assume a role itself.

set -euo pipefail

: "${ENDPOINT:?Set ENDPOINT to the API Gateway base URL for this stack.}"
: "${AWS_REGION:?Set AWS_REGION (the region the bearer-token secret lives in).}"
: "${AUTH_TOKEN_SECRET_NAME:?Set AUTH_TOKEN_SECRET_NAME to the Secrets Manager secret holding the bearer token.}"
: "${MCP_PROJECT:?Set MCP_PROJECT to the \"<owner>/<repo>\" to call at /mcp/<owner>/<repo>.}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RESET_STATE_FILE="${SCRIPT_DIR}/preview-reset-state.json"
BASE_URL="${ENDPOINT%/}"

echo "== Preview reset target: ${BASE_URL}, project ${MCP_PROJECT} =="

echo "== Reading the bearer token from Secrets Manager (${AUTH_TOKEN_SECRET_NAME}) — never a new Actions secret (I6) =="
TOKEN="$(aws secretsmanager get-secret-value \
  --region "$AWS_REGION" \
  --secret-id "$AUTH_TOKEN_SECRET_NAME" \
  --query SecretString \
  --output text)"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::${TOKEN}"
fi

echo
echo "== project_reset(${MCP_PROJECT}) through /mcp/${MCP_PROJECT} =="
RESPONSE="$(RESET_STATE_FILE="$RESET_STATE_FILE" MCP_PROJECT="$MCP_PROJECT" curl -sS -X POST "${BASE_URL}/mcp/${MCP_PROJECT}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer ${TOKEN}" \
  -d "$(RESET_STATE_FILE="$RESET_STATE_FILE" MCP_PROJECT="$MCP_PROJECT" node -e '
    const fs = require("node:fs");
    const state = fs.readFileSync(process.env.RESET_STATE_FILE, "utf-8");
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "project_reset",
        arguments: {
          repository: process.env.MCP_PROJECT,
          state,
          session: "preview-reset-workflow",
        },
      },
    }));
  ')")"

OK="$(RESPONSE_JSON="$RESPONSE" node -e '
  let body;
  try {
    body = JSON.parse(process.env.RESPONSE_JSON);
  } catch {
    process.stdout.write("unusable");
    process.exit(0);
  }
  const content = body.result?.structuredContent;
  if (body.result?.isError || !content) {
    process.stdout.write("unusable");
    process.exit(0);
  }
  process.stdout.write(content.committed === true ? "true" : "unusable");
')"
if [ "$OK" != "true" ]; then
  echo "FAILURE (preview reset): project_reset did not answer committed: true." >&2
  echo "Full response: ${RESPONSE}" >&2
  exit 1
fi
echo "OK — ${MCP_PROJECT} was reset to scripts/preview-reset-state.json."
