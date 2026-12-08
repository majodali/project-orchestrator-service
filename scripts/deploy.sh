#!/usr/bin/env bash
#
# One-command deploy for project-orchestrator-service. See
# docs/runbook.md for what must be true before this runs (owner
# actions O1, O3, and O4) and what to do with what it prints.
#
# Required environment variables:
#   AWS_REGION                     The region chosen under O1.
#   AUTH_TOKEN_SECRET_NAME          Name (not ARN) of the Secrets
#                                   Manager secret created under O4
#                                   (docs/runbook.md Step 1). Never
#                                   read by this script — only named,
#                                   so CloudFormation can resolve it at
#                                   deploy time.
#   GITHUB_APP_ID                   The GitHub App's numeric ID
#                                   (owner action O3, docs/runbook.md).
#                                   Not secret.
#   GITHUB_APP_PRIVATE_KEY_SECRET_NAME   Name (not ARN) of the Secrets
#                                   Manager secret holding the App's
#                                   PEM private key (owner action O3).
#                                   Never read by this script, the same
#                                   pattern as AUTH_TOKEN_SECRET_NAME.
#   MCP_PROJECTS                    Comma-separated list of
#                                   "<owner>/<repo>" this deployment
#                                   serves, one endpoint path each
#                                   (node P2-N054). There is no bare
#                                   /mcp path (node P2-N059). No
#                                   default: a deployment with no list
#                                   refuses every call (RU-013), so this
#                                   script requires it rather than
#                                   deploying a misconfigured instance.
#   VIEW_TOKEN_SECRET_NAME          Name (not ARN) of the Secrets
#                                   Manager secret holding the web
#                                   view's token (node P2-N021, owner
#                                   action O-view-1; docs/runbook.md,
#                                   "The web view"). Never read by this
#                                   script, the same pattern as
#                                   AUTH_TOKEN_SECRET_NAME. Passed as
#                                   template.yaml's ViewTokenSecretName,
#                                   which has no default: when this is
#                                   unset the script warns and passes
#                                   nothing, and `sam deploy` refuses
#                                   the stack update for the missing
#                                   parameter, so `live` stays where
#                                   it was.
#
# Optional:
#   STACK_NAME       Default: project-orchestrator-service
#   STAGE            Default: prod — a deployment label only (resource
#                    tag), NOT the API Gateway stage. The HTTP API's
#                    stage is fixed to $default in template.yaml so the
#                    endpoint carries no stage segment; see that file's
#                    Stage parameter and HttpApi resource for why.
#   PREVIEW_DEPLOYS  Comma-separated list of
#                    "<owner>/<repo>|<workflow file>|<endpoint>", one
#                    per repository whose pull requests the service
#                    starts a preview run for at `task_open` of a
#                    `verify` step (node P2-N074; see docs/runbook.md,
#                    "Preview deployments"). Unlike MCP_PROJECTS, this
#                    is optional: unset means no repository has a
#                    preview configured, and template.yaml's
#                    PreviewDeploys parameter defaults to the same
#                    empty value this script passes when it is unset.
#   HELD_STATE       The held state's cutover (node P2-N025, C4;
#                    P2-N190): "off" (the default), "mirror" or "on".
#                    Unset leaves template.yaml's own default, "off",
#                    untouched — an ordinary deploy that does not name
#                    this does not change the cutover.
#   RESETTABLE_PROJECTS  Comma-separated list of "<owner>/<repo>", one
#                    per project `project_reset` may overwrite (node
#                    P2-N196). Optional, like PREVIEW_DEPLOYS: unset
#                    means no project is resettable, and
#                    template.yaml's ResettableProjects parameter
#                    defaults to the same empty value this script
#                    passes when it is unset.
#   DOMAIN_NAME      The owner's custom domain (node P2-N290), e.g.
#                    orchestrator.collab-build.net. Optional, like
#                    HELD_STATE above: unset means the stack declares no
#                    domain resource and the execute-api address alone
#                    keeps answering. Neither this nor HOSTED_ZONE_ID is
#                    a secret.
#   HOSTED_ZONE_ID   The Route 53 hosted zone id that hosts DOMAIN_NAME
#                    (node P2-N290). Optional, like DOMAIN_NAME: unset
#                    means no domain resource.

set -euo pipefail

: "${AWS_REGION:?Set AWS_REGION (the region chosen under O1; see docs/runbook.md).}"
: "${AUTH_TOKEN_SECRET_NAME:?Set AUTH_TOKEN_SECRET_NAME to the secret created under O4 (docs/runbook.md Step 1).}"
: "${GITHUB_APP_ID:?Set GITHUB_APP_ID to the numeric ID of the GitHub App (owner action O3; see docs/runbook.md).}"
: "${GITHUB_APP_PRIVATE_KEY_SECRET_NAME:?Set GITHUB_APP_PRIVATE_KEY_SECRET_NAME to the secret created under O3 (see docs/runbook.md).}"
: "${MCP_PROJECTS:?Set MCP_PROJECTS to the comma-separated list of \"<owner>/<repo>\" this deployment serves (node P2-N054; see docs/runbook.md).}"

# node P2-N021 — the web view's token secret. Passed only when set; see
# this variable's entry in the header comment for why an unset value
# warns here and is refused by `sam deploy` rather than by this guard.
VIEW_TOKEN_OVERRIDE=()
if [ -n "${VIEW_TOKEN_SECRET_NAME:-}" ]; then
  VIEW_TOKEN_OVERRIDE=("ViewTokenSecretName=${VIEW_TOKEN_SECRET_NAME}")
else
  echo "== WARNING: VIEW_TOKEN_SECRET_NAME is not set (owner actions O-view-1 and O-view-3; docs/runbook.md, \"The web view\"). sam deploy will refuse the missing ViewTokenSecretName parameter. ==" >&2
fi

# node P2-N099 (fault A) — `sam deploy --parameter-overrides` refuses
# "PreviewDeploys=" (an empty value in that shorthand form) with
# "Invalid value for '--parameter-overrides'", so an unset or empty
# PREVIEW_DEPLOYS must omit the override entirely; template.yaml's own
# default ("") then applies, the same value this would otherwise have
# passed.
PREVIEW_DEPLOYS_OVERRIDE=()
if [ -n "${PREVIEW_DEPLOYS:-}" ]; then
  PREVIEW_DEPLOYS_OVERRIDE=("PreviewDeploys=${PREVIEW_DEPLOYS}")
fi

# node P2-N025, C4 (P2-N190) — same reasoning as PREVIEW_DEPLOYS above:
# an unset or empty HELD_STATE omits the override so template.yaml's
# own default ("off") applies, rather than passing an empty value
# `sam deploy --parameter-overrides` refuses.
HELD_STATE_OVERRIDE=()
if [ -n "${HELD_STATE:-}" ]; then
  HELD_STATE_OVERRIDE=("HeldState=${HELD_STATE}")
fi

# node P2-N196 (F6) — the same "sam deploy --parameter-overrides"
# shorthand refuses "ResettableProjects=" too, so an unset or empty
# RESETTABLE_PROJECTS must omit the override entirely; template.yaml's
# own default ("") then applies, the same value this would otherwise
# have passed.
RESETTABLE_PROJECTS_OVERRIDE=()
if [ -n "${RESETTABLE_PROJECTS:-}" ]; then
  RESETTABLE_PROJECTS_OVERRIDE=("ResettableProjects=${RESETTABLE_PROJECTS}")
fi

# node P2-N290 — same "sam deploy --parameter-overrides" shorthand
# refuses an empty value, so an unset or empty DOMAIN_NAME /
# HOSTED_ZONE_ID must omit the override entirely; template.yaml's own
# defaults ("") then apply, leaving the HasDomain condition false.
DOMAIN_NAME_OVERRIDE=()
if [ -n "${DOMAIN_NAME:-}" ]; then
  DOMAIN_NAME_OVERRIDE=("DomainName=${DOMAIN_NAME}")
fi

HOSTED_ZONE_ID_OVERRIDE=()
if [ -n "${HOSTED_ZONE_ID:-}" ]; then
  HOSTED_ZONE_ID_OVERRIDE=("HostedZoneId=${HOSTED_ZONE_ID}")
fi

STACK_NAME="${STACK_NAME:-project-orchestrator-service}"
STAGE="${STAGE:-prod}"
SERVICE_COMMIT="$(git -C "$(dirname "${BASH_SOURCE[0]}")/.." rev-parse HEAD)"

# node P2-N015 (I4) — read back `live`'s actual current FunctionVersion
# before this ordinary deploy, and pass that same value back as the
# LiveVersion parameter override, so this stack update declares no
# change to it and CloudFormation leaves LiveAlias alone. This is the
# mechanism docs/findings/alias-assumptions.md (assumption 5)
# prescribes verbatim — see template.yaml's LiveVersion parameter for
# the full reasoning.
#
# node P2-N016 (T036) rework — this read-back protects an invariant
# ("`live` never points at `$LATEST`") that has to already hold before
# it can do any protecting: if `live` is actually at `$LATEST` (a
# mutable qualifier), reading it back and passing it straight through
# does not "declare no change" in any way that matters — `live` starts
# serving whatever `sam deploy` just uploaded the instant the function
# code updates, before this script's own smoke test ever runs. That is
# exactly the outage this task fixes (docs/runbook.md's K-011
# correction has the full account). So only one case now falls through
# silently to `$LATEST`: no stack exists yet at all (first-ever
# deploy — describe-stacks itself errors, `EXISTING_FUNCTION_NAME`
# stays empty). Once a stack exists, `live` (an `AWS::Lambda::Alias`
# resource created in that same stack) always exists too, so
# `get-alias --name live` succeeding is the ordinary case and failing
# is itself an anomaly — both a successful read-back of `$LATEST` and
# an outright `get-alias` failure now refuse to deploy rather than
# guess, per the "fail closed" requirement (I4). See
# docs/runbook.md's "One-time owner bootstrap" section for the exact
# commands to pin `live` away from `$LATEST` once, by hand, before the
# next deploy — this script cannot do that for the owner (it does not
# hold the read-write moment a human choosing what "tested" means
# requires).
LIVE_VERSION='$LATEST'
EXISTING_FUNCTION_NAME="$(aws cloudformation describe-stacks \
  --region "$AWS_REGION" \
  --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='McpFunctionName'].OutputValue" \
  --output text 2>/dev/null || true)"
if [ -n "$EXISTING_FUNCTION_NAME" ] && [ "$EXISTING_FUNCTION_NAME" != "None" ]; then
  if ! READ_BACK="$(aws lambda get-alias \
    --region "$AWS_REGION" \
    --function-name "$EXISTING_FUNCTION_NAME" \
    --name live \
    --query FunctionVersion \
    --output text)"; then
    echo "== REFUSING TO DEPLOY (node P2-N016, I4 — fail closed) ==" >&2
    echo "Stack '$STACK_NAME' already exists (function: $EXISTING_FUNCTION_NAME)," >&2
    echo "but 'aws lambda get-alias --name live' failed (see its own error above)." >&2
    echo "This script cannot confirm 'live' is safely pinned away from \$LATEST," >&2
    echo "so it will not deploy. Investigate by hand (aws lambda get-alias" >&2
    echo "--function-name '$EXISTING_FUNCTION_NAME' --name live) before retrying." >&2
    exit 1
  fi
  if [ "$READ_BACK" = '$LATEST' ]; then
    echo "== REFUSING TO DEPLOY (node P2-N016, I4 — fail closed) ==" >&2
    echo "'live' is currently pinned to \$LATEST on stack '$STACK_NAME'" >&2
    echo "(function: $EXISTING_FUNCTION_NAME). \$LATEST is mutable, so this" >&2
    echo "deploy would move production the instant 'sam deploy' updates the" >&2
    echo "function's code — before any smoke test runs. See docs/runbook.md's" >&2
    echo "\"One-time owner bootstrap\" section; the short version, run once by" >&2
    echo "hand before retrying this script:" >&2
    echo "  NEW_VERSION=\$(aws lambda publish-version --region '$AWS_REGION' \\" >&2
    echo "    --function-name '$EXISTING_FUNCTION_NAME' --query Version --output text)" >&2
    echo "  aws lambda update-alias --region '$AWS_REGION' \\" >&2
    echo "    --function-name '$EXISTING_FUNCTION_NAME' --name live \\" >&2
    echo "    --function-version \"\$NEW_VERSION\"" >&2
    echo "Then confirm with: aws lambda get-alias --region '$AWS_REGION' \\" >&2
    echo "  --function-name '$EXISTING_FUNCTION_NAME' --name live --query FunctionVersion" >&2
    echo "— it must print a plain number, not \$LATEST, before this script is re-run." >&2
    exit 1
  fi
  LIVE_VERSION="$READ_BACK"
fi
echo "== live is currently at FunctionVersion=${LIVE_VERSION} — this deploy will not move it (I4) =="

echo "== sam build (esbuild bundling src/lambda.ts) =="
sam build

echo
echo "== sam deploy: stack '$STACK_NAME', region '$AWS_REGION', stage '$STAGE' =="
sam deploy \
  --stack-name "$STACK_NAME" \
  --region "$AWS_REGION" \
  --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --no-confirm-changeset \
  --no-fail-on-empty-changeset \
  --parameter-overrides \
    "Stage=${STAGE}" \
    "AuthTokenSecretName=${AUTH_TOKEN_SECRET_NAME}" \
    "McpProjects=${MCP_PROJECTS}" \
    "ServiceCommit=${SERVICE_COMMIT}" \
    "GithubAppId=${GITHUB_APP_ID}" \
    "GithubAppPrivateKeySecretName=${GITHUB_APP_PRIVATE_KEY_SECRET_NAME}" \
    "LiveVersion=${LIVE_VERSION}" \
    ${VIEW_TOKEN_OVERRIDE[@]+"${VIEW_TOKEN_OVERRIDE[@]}"} \
    ${PREVIEW_DEPLOYS_OVERRIDE[@]+"${PREVIEW_DEPLOYS_OVERRIDE[@]}"} \
    ${HELD_STATE_OVERRIDE[@]+"${HELD_STATE_OVERRIDE[@]}"} \
    ${RESETTABLE_PROJECTS_OVERRIDE[@]+"${RESETTABLE_PROJECTS_OVERRIDE[@]}"} \
    ${DOMAIN_NAME_OVERRIDE[@]+"${DOMAIN_NAME_OVERRIDE[@]}"} \
    ${HOSTED_ZONE_ID_OVERRIDE[@]+"${HOSTED_ZONE_ID_OVERRIDE[@]}"}

echo
echo "== Endpoint =="
aws cloudformation describe-stacks \
  --region "$AWS_REGION" \
  --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='Endpoint'].OutputValue" \
  --output text
