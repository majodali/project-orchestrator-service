#!/usr/bin/env bash
#
# node P2-N073 (docs/specs/p2-n063-verify-before-deploy.md, child B, in
# majodali/project-orchestrator) — the preview workflow's gate step,
# extracted from .github/workflows/preview.yml so it can be tested
# (test/previewGateCheck.test.ts). Decides what the workflow deploys,
# or refuses, before any AWS credential is configured (criterion 2) or
# any checkout happens.
#
# Refuses a pull request whose head repository is not this one
# (criterion 2), and, separately, a pull request that is not open —
# merged or closed — naming its state: GitHub drops a pull request's
# `refs/pull/<n>/merge` ref once it is merged or closed, so without
# this check a stale pull request number fails later at checkout with
# an unrelated-looking git error (preview run 3, 2026-11-28, against
# an already-merged #68) rather than a clear refusal here.
#
# Prints "skip=...", and on a non-skipped run "ref=..." and
# "label=...", to stdout as "key=value" lines — the caller redirects
# this into "$GITHUB_OUTPUT". Every other message goes to stderr.
# Refuses (exit non-zero) rather than deploying anything it cannot
# decide about.
#
# Required environment variables:
#   EVENT_NAME                  github.event_name: "schedule" or
#                                "workflow_dispatch".
#   REPO                         github.repository ("<owner>/<repo>").
# Required for a "workflow_dispatch" event:
#   PR_NUMBER                    The pull request number to deploy.
#   GH_TOKEN                     Used by `gh api` to read the pull
#                                request.
# Optional for a "schedule" event:
#   PREVIEW_SCHEDULE_ENABLED     "false" skips the scheduled refresh
#                                (default: enabled).

set -euo pipefail

: "${EVENT_NAME:?Set EVENT_NAME to the triggering event (schedule or workflow_dispatch).}"
: "${REPO:?Set REPO to \"<owner>/<repo>\".}"

if [ "$EVENT_NAME" = "schedule" ]; then
  if [ "${PREVIEW_SCHEDULE_ENABLED:-true}" = "false" ]; then
    echo "PREVIEW_SCHEDULE_ENABLED is 'false' — skipping the scheduled refresh. See docs/runbook.md's \"Preview deployments\" section to resume." >&2
    echo "skip=true"
    exit 0
  fi
  echo "skip=false"
  echo "ref=refs/heads/main"
  echo "label=main (scheduled refresh)"
  exit 0
fi

if [ -z "${PR_NUMBER:-}" ]; then
  echo "pull_request_number is required for a manual dispatch." >&2
  exit 1
fi

PR_INFO="$(gh api "repos/${REPO}/pulls/${PR_NUMBER}" --jq '[.head.repo.full_name, .state, (.merged | tostring)] | join("|")')"
IFS='|' read -r HEAD_REPO PR_STATE PR_MERGED <<<"$PR_INFO"

if [ "$HEAD_REPO" != "$REPO" ]; then
  echo "Refusing: pull request #${PR_NUMBER}'s head repository is '${HEAD_REPO}', not '${REPO}'. Nothing was deployed." >&2
  exit 1
fi

if [ "$PR_STATE" != "open" ]; then
  if [ "$PR_MERGED" = "true" ]; then
    echo "Refusing: pull request #${PR_NUMBER} is merged; a preview deploys an open pull request. Nothing was deployed." >&2
  else
    echo "Refusing: pull request #${PR_NUMBER} is ${PR_STATE}; a preview deploys an open pull request. Nothing was deployed." >&2
  fi
  exit 1
fi

echo "skip=false"
echo "ref=refs/pull/${PR_NUMBER}/merge"
echo "label=pull request #${PR_NUMBER}"
