#!/usr/bin/env bash
#
# Criterion 7 of node P2-N073 (docs/specs/p2-n063-verify-before-deploy.md,
# child B, in majodali/project-orchestrator): the preview answers through
# its own API Gateway endpoint — GET /health returns 200, and
# /mcp/<owner>/<repo> answers `service_identity` at the deployed commit.
#
# This is a separate check from scripts/smoke-test.sh, which exercises
# the preview's `preprod` Function URL directly (criterion 8) — that
# path never touches API Gateway at all, so it cannot prove this
# endpoint's own routing (the fault class node P2-N054 found: a route
# missing from template.yaml answers API Gateway's own 404, not the
# application's). This check runs after `live` is promoted
# (.github/workflows/preview.yml), because `Endpoint` routes to
# `LiveAlias`, not `preprod`.
#
# Required environment variables:
#   ENDPOINT                 The API Gateway base URL (the stack's
#                             `Endpoint` output; no stage segment, no
#                             trailing slash).
#   AWS_REGION                The region the bearer-token secret lives
#                             in.
#   AUTH_TOKEN_SECRET_NAME    Name (not ARN) of the Secrets Manager
#                             secret holding the bearer token. Read
#                             here at run time, the same way
#                             scripts/smoke-test.sh does — never a
#                             literal, never a new Actions secret (I6).
#   MCP_PROJECT                The "<owner>/<repo>" this check calls at
#                             /mcp/<owner>/<repo> (D150: the preview's
#                             own fixture project).
#   EXPECTED_COMMIT            The commit this run deployed (the merge
#                             ref's own commit — `git rev-parse HEAD`
#                             at deploy time, the same value
#                             scripts/deploy.sh passes as
#                             `ServiceCommit`). `service_identity`'s
#                             own `commit` field must equal this.
#
# AWS credentials come from whatever the caller already has configured
# (the preview deploy role's OIDC session in CI) — this script does
# not assume a role itself.

set -euo pipefail

: "${ENDPOINT:?Set ENDPOINT to the API Gateway base URL for this stack.}"
: "${AWS_REGION:?Set AWS_REGION (the region the bearer-token secret lives in).}"
: "${AUTH_TOKEN_SECRET_NAME:?Set AUTH_TOKEN_SECRET_NAME to the Secrets Manager secret holding the bearer token.}"
: "${MCP_PROJECT:?Set MCP_PROJECT to the \"<owner>/<repo>\" to call at /mcp/<owner>/<repo>.}"
: "${EXPECTED_COMMIT:?Set EXPECTED_COMMIT to the commit this run deployed.}"

BASE_URL="${ENDPOINT%/}"

echo "== Preview endpoint check target: ${BASE_URL} =="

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
echo "== Check 1/3: GET ${BASE_URL}/health returns 200 =="
HEALTH_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/health")"
if [ "$HEALTH_STATUS" != "200" ]; then
  echo "FAILURE (check 1/3, /health): GET ${BASE_URL}/health returned ${HEALTH_STATUS}, expected 200." >&2
  exit 1
fi
echo "OK — /health returned 200 through the API Gateway endpoint."

echo
echo "== Check 2/3: /mcp/${MCP_PROJECT} answers service_identity at ${EXPECTED_COMMIT} =="
IDENTITY_RESPONSE="$(curl -sS -X POST "${BASE_URL}/mcp/${MCP_PROJECT}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer ${TOKEN}" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"service_identity","arguments":{}}}')"
ACTUAL_COMMIT="$(IDENTITY_JSON="$IDENTITY_RESPONSE" EXPECTED="$EXPECTED_COMMIT" node -e '
  let body;
  try {
    body = JSON.parse(process.env.IDENTITY_JSON);
  } catch {
    process.exit(0);
  }
  const content = body.result?.structuredContent;
  if (body.result?.isError || !content) process.exit(0);
  if (typeof content.commit === "string") process.stdout.write(content.commit);
')"
if [ -z "$ACTUAL_COMMIT" ]; then
  echo "FAILURE (check 2/3, service_identity): no commit in the response." >&2
  echo "Full response: ${IDENTITY_RESPONSE}" >&2
  exit 1
fi
if [ "$ACTUAL_COMMIT" != "$EXPECTED_COMMIT" ]; then
  echo "FAILURE (check 2/3, service_identity): answered commit ${ACTUAL_COMMIT}, expected ${EXPECTED_COMMIT}." >&2
  exit 1
fi
echo "OK — /mcp/${MCP_PROJECT} answered service_identity at commit ${ACTUAL_COMMIT}."

echo
echo "== Check 3/3: GET ${BASE_URL}/ returns 302 with Location: /view =="
ROOT_HEADERS="$(mktemp)"
ROOT_STATUS="$(curl -sS -o /dev/null -D "$ROOT_HEADERS" -w '%{http_code}' "${BASE_URL}/")"
if [ "$ROOT_STATUS" != "302" ]; then
  echo "FAILURE (check 3/3, /): GET ${BASE_URL}/ returned ${ROOT_STATUS}, expected 302." >&2
  rm -f "$ROOT_HEADERS"
  exit 1
fi
ROOT_LOCATION="$(grep -i '^location:' "$ROOT_HEADERS" | tail -n1 | sed -E 's/^[Ll]ocation:[[:space:]]*//' | tr -d '\r\n')"
rm -f "$ROOT_HEADERS"
if [ "$ROOT_LOCATION" != "/view" ]; then
  echo "FAILURE (check 3/3, /): GET ${BASE_URL}/ answered Location: ${ROOT_LOCATION}, expected /view." >&2
  exit 1
fi
echo "OK — / returned 302 with Location: /view through the API Gateway endpoint."

echo
echo "== Preview endpoint check passed: all three checks OK against ${BASE_URL} =="
