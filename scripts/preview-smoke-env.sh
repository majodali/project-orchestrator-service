#!/usr/bin/env bash
#
# node P2-N207 — supplies scripts/smoke-test.sh's whole environment in
# the preview workflow (.github/workflows/preview.yml), following the
# ref being deployed rather than naming each variable in the workflow
# file itself.
#
# GitHub always runs the dispatched/scheduled workflow's own copy of
# preview.yml from `main`, never the ref being deployed (see that
# file's own top comment, and docs/runbook.md's "How a preview is
# started"). So a pull request that makes smoke-test.sh require a new
# environment variable used to fail its own preview run: main's
# preview.yml did not know the new variable's name, let alone its
# value. This script closes that gap by reading the required-variable
# list out of the deployed ref's own copy of smoke-test.sh — already
# on disk by the time this runs, checked out by the "Checkout the ref
# to deploy" step — instead of the workflow file naming the list.
#
# A required name is one of smoke-test.sh's own
# `: "${NAME:?...}"` guards. Two names the workflow already computes
# itself keep doing so (SERVICE_URL: the stack's preprod Function URL;
# AWS_REGION: shared with production, vars.AWS_REGION). MCP_PROJECT
# keeps its existing repository variable name, PREVIEW_MCP_PROJECTS
# (plural; predates this script). Every other required name is read
# from the repository variable of the same name prefixed "PREVIEW_" —
# the prefix every other preview-only setting already uses — so a new
# required setting needs only that repository variable added, never a
# change to preview.yml, before its pull request's own preview run can
# pass (criterion 2).
#
# Required environment variables:
#   SMOKE_TEST_SCRIPT   Path to the smoke test script to read the
#                        required-variable list from — the deployed
#                        ref's own copy.
#   SERVICE_URL_VALUE    The value for SERVICE_URL (the stack's preprod
#                        Function URL output).
#   AWS_REGION_VALUE     The value for AWS_REGION (vars.AWS_REGION).
#   ALL_VARS_JSON        Every repository variable, as JSON
#                        (`${{ toJson(vars) }}`).
#
# Prints "NAME=VALUE" lines to stdout, one per required variable, in
# the order smoke-test.sh declares them — the caller appends this to
# "$GITHUB_ENV" (the same append-to-output shape as
# scripts/preview-gate-check.sh). None of these names are themselves
# secret values (R14/I6: a secret's own value is always read from
# Secrets Manager at run time, inside the script that needs it, never
# passed as a literal here) — so nothing here needs masking, the same
# as preview.yml's existing AUTH_TOKEN_SECRET_NAME and
# VIEW_TOKEN_SECRET_NAME env entries.
#
# Refuses, naming the missing repository variable, rather than leaving
# the smoke test to fail later with a bare "Set NAME to ...".

set -euo pipefail

: "${SMOKE_TEST_SCRIPT:?Set SMOKE_TEST_SCRIPT to the deployed ref's own smoke test script.}"
: "${SERVICE_URL_VALUE:?Set SERVICE_URL_VALUE to the preview's preprod Function URL.}"
: "${AWS_REGION_VALUE:?Set AWS_REGION_VALUE to vars.AWS_REGION.}"
: "${ALL_VARS_JSON:?Set ALL_VARS_JSON to \${{ toJson(vars) }}.}"

if [ ! -f "$SMOKE_TEST_SCRIPT" ]; then
  echo "SMOKE_TEST_SCRIPT '${SMOKE_TEST_SCRIPT}' does not exist in the deployed ref." >&2
  exit 1
fi

REQUIRED_NAMES="$(grep -Eo '^: "\$\{[A-Z_]+:\?' "$SMOKE_TEST_SCRIPT" | sed -E 's/^: "\$\{([A-Z_]+):\?/\1/')"

if [ -z "$REQUIRED_NAMES" ]; then
  echo "Found no ': \"\${NAME:?...}\"' required-variable guard in ${SMOKE_TEST_SCRIPT}." >&2
  exit 1
fi

while IFS= read -r NAME; do
  case "$NAME" in
    SERVICE_URL)
      VALUE="$SERVICE_URL_VALUE"
      ;;
    AWS_REGION)
      VALUE="$AWS_REGION_VALUE"
      ;;
    *)
      case "$NAME" in
        MCP_PROJECT)
          REPO_VAR_NAME="PREVIEW_MCP_PROJECTS"
          ;;
        *)
          REPO_VAR_NAME="PREVIEW_${NAME}"
          ;;
      esac
      VALUE="$(ALL_VARS_JSON="$ALL_VARS_JSON" REPO_VAR_NAME="$REPO_VAR_NAME" node -e '
        const vars = JSON.parse(process.env.ALL_VARS_JSON);
        process.stdout.write(vars[process.env.REPO_VAR_NAME] ?? "");
      ')"
      if [ -z "$VALUE" ]; then
        echo "${SMOKE_TEST_SCRIPT} requires \"${NAME}\", and no repository variable \"${REPO_VAR_NAME}\" is set. See docs/runbook.md, \"How a preview is started\"." >&2
        exit 1
      fi
      ;;
  esac
  echo "${NAME}=${VALUE}"
done <<<"$REQUIRED_NAMES"
