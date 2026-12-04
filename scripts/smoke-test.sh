#!/usr/bin/env bash
#
# Smoke test for project-orchestrator-service (node P2-N016, chunk 2
# child D of docs/specs/p2-n012-deploy-from-ci-on-merge.md in the
# coordinating repository). Five checks, in order: `/health` returns
# 200; `tools/list` carries the eleven tools; `plan_read` answers the
# state file at a commit (a read: the smoke test never writes); (node
# P2-N021, the web view) signing in with the view token, reading
# `/view` (the index over this deployment's projects, node P2-N057),
# and following its first project's own link, which returns 200 with
# a 40-character SHA in the page's header; and (node P2-N134, docs/
# specs/p2-n025-held-state.md "C2 — a write check in the deploy") a
# write — `task_open` then `task_close` with status `stale` — against
# the fixture project majodali/orchestrator-preview's own node for
# exactly this (`P1-N002`, "Fixture leaf for a write"), which a
# `stale` close leaves offering the same step, so the fixture
# converges back but for the task record and two journal lines.
# Any failure
# prints "SMOKE FAILURE" naming the check and exits non-zero — the
# deploy workflow (.github/workflows/deploy.yml) runs this against the
# preprod Function URL before promoting `live`, so a non-zero exit
# here stops that promotion (G5).
#
# Runnable by hand from a workstation against either endpoint (I8) —
# see docs/runbook.md's "Running the smoke test by hand" note.
#
# No new dependency (R14): curl, the AWS CLI (already a prerequisite —
# see docs/runbook.md's "What you need before you start"), and Node's
# own built-ins only. No jq.
#
# Required environment variables:
#   SERVICE_URL              The base URL to test: $ENDPOINT
#                             (production; no trailing slash) or
#                             $PREPROD_ENDPOINT (a Lambda Function URL,
#                             which itself carries a trailing slash —
#                             this script normalizes either shape).
#   AWS_REGION                The region the bearer-token secret lives
#                             in.
#   AUTH_TOKEN_SECRET_NAME    Name (not ARN) of the Secrets Manager
#                             secret holding the bearer token (the same
#                             secret docs/runbook.md Step 1 creates).
#                             Read here at run time via
#                             `aws secretsmanager get-secret-value` —
#                             never a literal, never a new Actions
#                             secret (I6).
#   VIEW_TOKEN_SECRET_NAME    Name (not ARN) of the Secrets Manager
#                             secret holding the web view's token
#                             (node P2-N021, owner action O-view-1).
#                             Read here at run time the same way, for
#                             check 4 only.
#   MCP_PROJECT                The "<owner>/<repo>" this script calls
#                             at /mcp/<owner>/<repo> (P2-N059: the bare
#                             /mcp path is retired). This deployment's
#                             coordinating project,
#                             majodali/project-orchestrator.
#
# AWS credentials come from whatever the caller already has configured
# (the deploy role's OIDC session in CI, or the operator's own AWS
# credentials by hand) — this script does not assume a role itself.

set -euo pipefail

: "${SERVICE_URL:?Set SERVICE_URL to the endpoint to test (\$ENDPOINT or \$PREPROD_ENDPOINT).}"
: "${AWS_REGION:?Set AWS_REGION (the region the bearer-token secret lives in).}"
: "${AUTH_TOKEN_SECRET_NAME:?Set AUTH_TOKEN_SECRET_NAME to the Secrets Manager secret holding the bearer token.}"
: "${VIEW_TOKEN_SECRET_NAME:?Set VIEW_TOKEN_SECRET_NAME to the Secrets Manager secret holding the web view token (O-view-1).}"
: "${MCP_PROJECT:?Set MCP_PROJECT to the \"<owner>/<repo>\" to call at /mcp/<owner>/<repo>.}"

# Strip exactly one trailing slash, so both $ENDPOINT (none) and
# $PREPROD_ENDPOINT (a Function URL, which always carries one) work
# unmodified.
BASE_URL="${SERVICE_URL%/}"

echo "== Smoke test target: ${BASE_URL} =="

echo "== Reading the bearer token from Secrets Manager (${AUTH_TOKEN_SECRET_NAME}) — never a new Actions secret (I6) =="
TOKEN="$(aws secretsmanager get-secret-value \
  --region "$AWS_REGION" \
  --secret-id "$AUTH_TOKEN_SECRET_NAME" \
  --query SecretString \
  --output text)"
# Mask immediately, before anything below could echo it — the same
# caution docs/runbook.md's "Running the smoke test by hand" note
# gives a human running this directly: never `echo "$TOKEN"`.
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::${TOKEN}"
fi

mcp_call() {
  # $1 = JSON request body. Prints only the response body; never
  # echoes $TOKEN itself.
  curl -sS -X POST "${BASE_URL}/mcp/${MCP_PROJECT}" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -H "Authorization: Bearer ${TOKEN}" \
    -d "$1"
}

echo
echo "== Check 1/5: GET /health returns 200 =="
HEALTH_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${BASE_URL}/health")"
if [ "$HEALTH_STATUS" != "200" ]; then
  echo "SMOKE FAILURE (check 1/5, /health): GET ${BASE_URL}/health returned ${HEALTH_STATUS}, expected 200." >&2
  # node P2-N016 (T036) — this exact failure (a 403 on preprod's own
  # /health) was Lambda's own function-URL authorization layer, not
  # the application (src/httpApp.ts never authenticates /health):
  # confirmed by the response carrying an `x-amzn-ErrorType` header
  # and Lambda's function-URL troubleshooting link, not the app's own
  # JSON error shape. Diagnostic only — never changes this check's
  # pass/fail outcome, just makes that signature visible on this run's
  # own log instead of requiring a second, by-hand `curl -i`.
  if [ "$HEALTH_STATUS" = "403" ]; then
    HEALTH_HEADERS="$(curl -sS -o /dev/null -D - "${BASE_URL}/health" || true)"
    if printf '%s' "$HEALTH_HEADERS" | grep -qi '^x-amzn-errortype:'; then
      echo "This 403 carries Lambda's own 'x-amzn-ErrorType' header — Lambda's" >&2
      echo "function-URL authorization layer refused the request before it ever" >&2
      echo "reached the application, not an application-level 403. See" >&2
      echo "docs/runbook.md's Troubleshooting entry for this exact signature." >&2
      printf '%s\n' "$HEALTH_HEADERS" | grep -i '^x-amzn-errortype:' >&2
    fi
  fi
  exit 1
fi
echo "OK — /health returned 200."

echo
echo "== Check 2/5: tools/list carries the eleven tools =="
# An answer reaches the helper on standard input, never through the
# environment: Linux refuses a single environment value over about
# 128 KB ("Argument list too long"), and plan_read's answer passed
# that size on 2026-11-27, failing this script before it read the
# answer (Deploy runs 57 and 58).
TOOLS_RESPONSE="$(mcp_call '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}')"
MISSING_TOOLS="$(printf '%s' "$TOOLS_RESPONSE" | node -e '
  const required = [
    "service_identity",
    "plan_read",
    "node_update",
    "node_add",
    "node_remove",
    "task_next",
    "task_open",
    "task_close",
    "task_cost",
    "decision_open",
    "decision_close",
  ];
  let body;
  try {
    body = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  } catch {
    process.stdout.write(required.join(","));
    process.exit(0);
  }
  const names = new Set((body.result?.tools ?? []).map((t) => t.name));
  process.stdout.write(required.filter((name) => !names.has(name)).join(","));
')"
if [ -n "$MISSING_TOOLS" ]; then
  echo "SMOKE FAILURE (check 2/5, tools/list): missing tool(s): ${MISSING_TOOLS}." >&2
  echo "Full response: ${TOOLS_RESPONSE}" >&2
  exit 1
fi
echo "OK — tools/list carries the eleven tools."

echo
echo "== Check 3/5: plan_read answers the state file at a commit =="
# A read only: the smoke test never writes the coordinating repository.
READ_RESPONSE="$(mcp_call '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"plan_read","arguments":{}}}')"
READ_SHA="$(printf '%s' "$READ_RESPONSE" | node -e '
  let body;
  try {
    body = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
  const content = body.result?.structuredContent;
  if (body.result?.isError || !content) process.exit(0);
  const sha = content.sha;
  const nodes = Array.isArray(content.nodes) ? content.nodes.length : 0;
  if (typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) && nodes > 0) process.stdout.write(sha);
')"
if [ -z "$READ_SHA" ]; then
  echo "SMOKE FAILURE (check 3/5, plan_read): no 40-character SHA with nodes in the response." >&2
  echo "Full response: ${READ_RESPONSE}" >&2
  exit 1
fi
echo "OK — plan_read answered the state file at commit ${READ_SHA}."

echo
echo "== Check 4/5: sign in to the web view and read the tree page =="
# node P2-N021 (criterion V19). The view token is read from Secrets
# Manager at run time, as the bearer token is above, and masked at
# once. It reaches curl on standard input, never in its arguments.
VIEW_TOKEN="$(aws secretsmanager get-secret-value \
  --region "$AWS_REGION" \
  --secret-id "$VIEW_TOKEN_SECRET_NAME" \
  --query SecretString \
  --output text)"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::${VIEW_TOKEN}"
fi
VIEW_WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$VIEW_WORK_DIR"' EXIT
SIGN_IN_STATUS="$(printf '%s' "$VIEW_TOKEN" | curl -sS -o /dev/null \
  -D "${VIEW_WORK_DIR}/sign-in-headers" \
  -w '%{http_code}' \
  -X POST "${BASE_URL}/view/sign-in" \
  --data-urlencode "token@-")"
if [ "$SIGN_IN_STATUS" != "303" ]; then
  echo "SMOKE FAILURE (check 4/5, /view sign-in): POST ${BASE_URL}/view/sign-in returned ${SIGN_IN_STATUS}, expected 303." >&2
  exit 1
fi
# The cookie is Secure; it is sent back as a header rather than through
# a cookie jar, so the check reads the same against either endpoint.
VIEW_COOKIE="$(tr -d '\r' < "${VIEW_WORK_DIR}/sign-in-headers" \
  | sed -n 's/^[Ss][Ee][Tt]-[Cc][Oo][Oo][Kk][Ii][Ee]: \(po_view=[^;]*\).*/\1/p' \
  | head -n 1)"
if [ -z "$VIEW_COOKIE" ]; then
  echo "SMOKE FAILURE (check 4/5, /view sign-in): the 303 set no view cookie." >&2
  exit 1
fi
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "::add-mask::${VIEW_COOKIE}"
fi
printf 'Cookie: %s\n' "$VIEW_COOKIE" > "${VIEW_WORK_DIR}/cookie-header"
VIEW_STATUS="$(curl -sS -o "${VIEW_WORK_DIR}/view.html" -w '%{http_code}' \
  -H "@${VIEW_WORK_DIR}/cookie-header" \
  "${BASE_URL}/view")"
if [ "$VIEW_STATUS" != "200" ]; then
  echo "SMOKE FAILURE (check 4/5, /view): GET ${BASE_URL}/view returned ${VIEW_STATUS}, expected 200." >&2
  exit 1
fi
# /view is the index over the deployment's projects (node P2-N057): it
# carries no commit of its own, so this check follows the first
# project's own link to its tree, which does.
VIEW_PROJECT_PATH="$(grep -Eo '<a class="row-title" href="/view/[^"]+"' "${VIEW_WORK_DIR}/view.html" \
  | head -n 1 \
  | sed -E 's/^<a class="row-title" href="([^"]+)"$/\1/')"
if [ -z "$VIEW_PROJECT_PATH" ]; then
  echo "SMOKE FAILURE (check 4/5, /view): the index names no project." >&2
  exit 1
fi
VIEW_TREE_STATUS="$(curl -sS -o "${VIEW_WORK_DIR}/view-tree.html" -w '%{http_code}' \
  -H "@${VIEW_WORK_DIR}/cookie-header" \
  "${BASE_URL}${VIEW_PROJECT_PATH}")"
if [ "$VIEW_TREE_STATUS" != "200" ]; then
  echo "SMOKE FAILURE (check 4/5, ${VIEW_PROJECT_PATH}): GET ${BASE_URL}${VIEW_PROJECT_PATH} returned ${VIEW_TREE_STATUS}, expected 200." >&2
  exit 1
fi
VIEW_SHA="$(grep -Eo '<code data-sha>[0-9a-f]{40}</code>' "${VIEW_WORK_DIR}/view-tree.html" \
  | head -n 1 \
  | sed -E 's/<[^>]*>//g' || true)"
if [ -z "$VIEW_SHA" ]; then
  echo "SMOKE FAILURE (check 4/5, ${VIEW_PROJECT_PATH}): the page's header carries no 40-character SHA." >&2
  exit 1
fi
echo "OK — /view returned 200 at commit ${VIEW_SHA}."

echo
echo "== Check 5/5: a write against the fixture project (node P2-N134) =="
# Criteria 4 and 5 of node P2-N025 (docs/specs/p2-n025-held-state.md,
# "C2 — a write check in the deploy"): task_open on a named node and
# step of the fixture project majodali/orchestrator-preview (D150),
# then task_close with status `stale`. `stale` advances nothing —
# task_open moves no node for a `plan` or `specify` step, and a
# `stale` close leaves the node offering the same step — so the
# fixture converges back but for the task record and two journal
# lines. P1-N002 ("Fixture leaf for a write") is the fixture's own
# node for exactly this check, named here as a fact about the
# fixture's own content (docs/runbook.md), not this deployment's
# configuration — unlike MCP_PROJECTS, nothing here varies by
# deployment. It needs the endpoint path
# /mcp/majodali/orchestrator-preview, which exists only once the
# fixture is in MCP_PROJECTS (src/projects.ts, owner action O-N025-2).
FIXTURE_PROJECT="majodali/orchestrator-preview"
FIXTURE_WRITE_NODE="P1-N002"
FIXTURE_WRITE_STEP="plan"

fixture_mcp_call() {
  # $1 = JSON request body. Prints only the response body; never
  # echoes $TOKEN itself. Reuses the bearer token read for checks 2
  # and 3 above — the fixture project is served by this same
  # deployment, not a separate one.
  curl -sS -X POST "${BASE_URL}/mcp/${FIXTURE_PROJECT}" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -H "Authorization: Bearer ${TOKEN}" \
    -d "$1"
}

OPEN_REQUEST="$(FIXTURE_WRITE_NODE="$FIXTURE_WRITE_NODE" FIXTURE_WRITE_STEP="$FIXTURE_WRITE_STEP" node -e '
  process.stdout.write(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "task_open",
      arguments: {
        nodeId: process.env.FIXTURE_WRITE_NODE,
        step: process.env.FIXTURE_WRITE_STEP,
        taken: "service",
        session: "smoke-test",
      },
    },
  }));
')"
OPEN_RESPONSE="$(fixture_mcp_call "$OPEN_REQUEST")"
TASK_ID="$(printf '%s' "$OPEN_RESPONSE" | node -e '
  let body;
  try {
    body = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
  const content = body.result?.structuredContent;
  if (body.result?.isError || !content) process.exit(0);
  const taskId = content.taskId;
  if (typeof taskId === "string" && /^T\d{3,}$/.test(taskId)) process.stdout.write(taskId);
')"
if [ -z "$TASK_ID" ]; then
  echo "SMOKE FAILURE (check 5/5, task_open): ${FIXTURE_PROJECT} did not offer step \"${FIXTURE_WRITE_STEP}\" on node ${FIXTURE_WRITE_NODE}." >&2
  echo "Full response: ${OPEN_RESPONSE}" >&2
  exit 1
fi

CLOSE_REQUEST="$(TASK_ID="$TASK_ID" node -e '
  process.stdout.write(JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "task_close",
      arguments: {
        taskId: process.env.TASK_ID,
        status: "stale",
        summary: "Smoke test write check (node P2-N134): a stale close, advancing nothing.",
        session: "smoke-test",
      },
    },
  }));
')"
CLOSE_RESPONSE="$(fixture_mcp_call "$CLOSE_REQUEST")"
CLOSE_OK="$(printf '%s' "$CLOSE_RESPONSE" | node -e '
  let body;
  try {
    body = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  } catch {
    process.exit(0);
  }
  if (body.result?.isError || !body.result?.structuredContent) process.exit(0);
  process.stdout.write("true");
')"
if [ "$CLOSE_OK" != "true" ]; then
  echo "SMOKE FAILURE (check 5/5, task_close): could not close ${TASK_ID} (${FIXTURE_PROJECT}, node ${FIXTURE_WRITE_NODE}, step \"${FIXTURE_WRITE_STEP}\") as stale." >&2
  echo "Full response: ${CLOSE_RESPONSE}" >&2
  exit 1
fi
echo "OK — opened and closed ${TASK_ID} against ${FIXTURE_PROJECT}'s ${FIXTURE_WRITE_NODE} (\"${FIXTURE_WRITE_STEP}\"), stale."

echo
echo "== Smoke test passed: all five checks OK against ${BASE_URL} =="
