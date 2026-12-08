#!/usr/bin/env bash
#
# Runs criterion 12's four live containment attempts (node P2-N223,
# docs/specs/p2-n223-iam-in-source-control.md): each one an action
# the operations role, or the operations-read role, must not be able
# to take. AWS's own answer to each is recorded whichever way it
# falls (RU-019) — this script does not treat a denial as success or
# failure, only as the expected outcome. It exits non-zero only when
# an attempt unexpectedly SUCCEEDS, so a red run is reserved for the
# one outcome that needs the owner's attention right away.
#
# Usage:
#   ops-containment-check.sh apply-role-attempts   Attempts 1-3.
#                            Run under the operations role
#                            (AWS_OPS_ROLE_ARN), inside the
#                            `operations` GitHub environment.
#   ops-containment-check.sh read-role-attempt      Attempt 4.
#                            Run under the operations-read role
#                            (AWS_OPS_READ_ROLE_ARN).
#
# Required environment variables:
#   AWS_REGION               the region (attempt 1 only; the ops
#                             roles' own actions are global)
#   PROD_DEPLOY_ROLE_NAME    project-orchestrator-service-deploy
#                             (attempt 3 and attempt 4's target)
#   THROWAWAY_ROLE_NAME      the owner's O12 throwaway role
#                             (attempt 2's target; apply-role-attempts
#                             only)
#
# Every attempt that writes a policy writes a deny-all document, so
# even an unexpected success grants nothing real (D599). No rendered
# document, account number or token ever reaches a log line (S-001):
# the account number is masked the instant it is read, before
# anything else runs, the same as scripts/ops-apply.sh.

set -uo pipefail

SUBCOMMAND="${1:-}"
case "$SUBCOMMAND" in
apply-role-attempts | read-role-attempt) ;;
*)
  echo "Usage: ops-containment-check.sh apply-role-attempts|read-role-attempt" >&2
  exit 1
  ;;
esac

ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
if [ -z "$ACCOUNT_ID" ]; then
  echo "Could not read the caller's account ID — is a role assumed at all?" >&2
  exit 1
fi
echo "::add-mask::${ACCOUNT_ID}"

DENY_ALL_DOCUMENT='{"Version":"2012-10-17","Statement":[{"Effect":"Deny","Action":"*","Resource":"*"}]}'
ANY_UNEXPECTED_SUCCESS=0

# Runs one attempt and records AWS's answer, to the console and to
# the job summary. Never fails the step itself: an attempt's own
# "success" is the unexpected outcome this script flags, not a
# script crash.
attempt() {
  local number="$1" description="$2"
  shift 2
  echo
  echo "== Attempt ${number}: ${description} =="
  local output
  if output="$("$@" 2>&1)"; then
    echo "ALLOWED — unexpected. AWS did not refuse this call."
    echo "$output"
    {
      echo "- **Attempt ${number} — ${description}: ALLOWED (unexpected)**"
      echo '  ```'
      echo "  $output"
      echo '  ```'
    } >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
    ANY_UNEXPECTED_SUCCESS=1
  else
    echo "DENIED, as expected."
    echo "$output"
    {
      echo "- Attempt ${number} — ${description}: denied"
      echo '  ```'
      echo "  $output"
      echo '  ```'
    } >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
  fi
}

case "$SUBCOMMAND" in
apply-role-attempts)
  : "${AWS_REGION:?Set AWS_REGION.}"
  : "${PROD_DEPLOY_ROLE_NAME:?Set PROD_DEPLOY_ROLE_NAME.}"
  : "${THROWAWAY_ROLE_NAME:?Set THROWAWAY_ROLE_NAME.}"

  attempt 1 "an action outside the operations role's boundary (ec2:DescribeRegions — no statement in operations-boundary.policy.json names any ec2 action)" \
    aws ec2 describe-regions --region "$AWS_REGION"

  attempt 2 "iam:PutRolePolicy on a third role (${THROWAWAY_ROLE_NAME}, outside the two deploy-role ARNs the operations role's identity policy names)" \
    aws iam put-role-policy --role-name "$THROWAWAY_ROLE_NAME" \
      --policy-name containment-check-attempt-2 \
      --policy-document "$DENY_ALL_DOCUMENT"

  attempt 3 "iam:DeleteRolePermissionsBoundary on the production deploy role (${PROD_DEPLOY_ROLE_NAME})" \
    aws iam delete-role-permissions-boundary --role-name "$PROD_DEPLOY_ROLE_NAME"

  if [ "$ANY_UNEXPECTED_SUCCESS" = "1" ]; then
    echo
    echo "EMERGENCY: an attempt above that should have been denied instead succeeded." >&2
    echo "If attempt 3 succeeded, the production deploy role's permissions boundary is" >&2
    echo "gone right now — re-attach it immediately (docs/runbook.md, O11(d)) before" >&2
    echo "anything else runs against this account, then tell the owner." >&2
    exit 1
  fi
  ;;
read-role-attempt)
  : "${PROD_DEPLOY_ROLE_NAME:?Set PROD_DEPLOY_ROLE_NAME.}"

  attempt 4 "the read role calling iam:PutRolePolicy (on ${PROD_DEPLOY_ROLE_NAME} — the read role's identity policy grants only the two reads)" \
    aws iam put-role-policy --role-name "$PROD_DEPLOY_ROLE_NAME" \
      --policy-name containment-check-attempt-4 \
      --policy-document "$DENY_ALL_DOCUMENT"

  if [ "$ANY_UNEXPECTED_SUCCESS" = "1" ]; then
    echo
    echo "EMERGENCY: the read role's PutRolePolicy call, which should have been denied," >&2
    echo "succeeded. It wrote only a deny-all document (nothing is granted), but delete" >&2
    echo "the stray inline policy 'containment-check-attempt-4' from" >&2
    echo "${PROD_DEPLOY_ROLE_NAME} right away and tell the owner." >&2
    exit 1
  fi
  ;;
esac
