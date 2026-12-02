#!/usr/bin/env bash
#
# Criterion 13 of node P2-N122 (docs/specs/p2-n113-fired-session-node.md,
# majodali/project-orchestrator), the unmatched half, D325's option B:
# `task_next`, called through the preview's own API Gateway endpoint
# with a well-formed but unmatched `session`, answers with no
# `firedFor` at all — the field-for-field-as-today answer criterion 8
# already covers at the unit level, proven here against the real
# deployment instead of a fake repository.
#
# The matched half cannot run here: the preview's own fixture project,
# majodali/orchestrator-preview, carries no orchestration/journal.jsonl
# (D325), so no `fired-session` line is ever there to match, whatever
# session is passed. That half's evidence is
# test/stateTools.test.ts's "task_next: firedFor" suite instead.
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
#                             scripts/preview-endpoint-check.sh does.
#   MCP_PROJECT                The "<owner>/<repo>" this check calls at
#                             /mcp/<owner>/<repo> (D150: the preview's
#                             own fixture project).
#
# AWS credentials come from whatever the caller already has configured
# (the preview deploy role's OIDC session in CI) — this script does
# not assume a role itself.

set -euo pipefail

: "${ENDPOINT:?Set ENDPOINT to the API Gateway base URL for this stack.}"
: "${AWS_REGION:?Set AWS_REGION (the region the bearer-token secret lives in).}"
: "${AUTH_TOKEN_SECRET_NAME:?Set AUTH_TOKEN_SECRET_NAME to the Secrets Manager secret holding the bearer token.}"
: "${MCP_PROJECT:?Set MCP_PROJECT to the \"<owner>/<repo>\" to call at /mcp/<owner>/<repo>.}"

BASE_URL="${ENDPOINT%/}"
UNMATCHED_SESSION="session_previewFiredForCheckUnmatched0"

echo "== Preview firedFor check (unmatched case) target: ${BASE_URL} =="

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
echo "== task_next(session: unmatched) through /mcp/${MCP_PROJECT} answers no firedFor =="
RESPONSE="$(curl -sS -X POST "${BASE_URL}/mcp/${MCP_PROJECT}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer ${TOKEN}" \
  -d "$(UNMATCHED_SESSION="$UNMATCHED_SESSION" node -e '
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "task_next",
        arguments: { session: process.env.UNMATCHED_SESSION },
      },
    }));
  ')")"

HAS_FIRED_FOR="$(RESPONSE_JSON="$RESPONSE" node -e '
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
  process.stdout.write(
    Object.prototype.hasOwnProperty.call(content, "firedFor") ? "true" : "false",
  );
')"
if [ "$HAS_FIRED_FOR" = "unusable" ]; then
  echo "FAILURE (preview firedFor check): task_next did not answer a usable structuredContent." >&2
  echo "Full response: ${RESPONSE}" >&2
  exit 1
fi
if [ "$HAS_FIRED_FOR" != "false" ]; then
  echo "FAILURE (preview firedFor check): task_next answered firedFor for an unmatched session; expected it omitted." >&2
  echo "Full response: ${RESPONSE}" >&2
  exit 1
fi
echo "OK — task_next omitted firedFor for the unmatched session, against the real preview deployment."
