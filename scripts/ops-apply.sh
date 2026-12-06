#!/usr/bin/env bash
#
# Applies the two deploy roles' documents from `ops/iam/` (node
# P2-N223, C1a). Touches the four deploy-role documents only — the
# five bootstrap documents (`docs/runbook.md`, O11) are the owner's
# to paste by hand, and this script never reads or writes them.
#
# Usage:
#   ops-apply.sh plan    Prints the diff between what AWS holds today
#                        and what the four files render to. Makes no
#                        change. Run under the operations-read role
#                        (AWS_OPS_READ_ROLE_ARN).
#   ops-apply.sh apply   Writes each document AWS does not already
#                        match. Run under the operations role
#                        (AWS_OPS_ROLE_ARN), after the owner approves
#                        the `operations` environment.
#
# Required environment variables (both subcommands):
#   AWS_REGION   The region the two deploy roles' resources carry in
#                their own `<REGION>` placeholder. Not every document
#                here uses it (the two trust documents do not), but
#                it is required uniformly so a missing region fails
#                loudly rather than rendering a placeholder nobody
#                asked for.
#
# No rendered document, account number, or token ever reaches a log
# line or an artifact (node P2-N223 specification, finding 2): the
# account number is masked the instant it is read, before anything
# else is printed, and every diff and write below works on in-memory
# strings only — nothing is written to a file this workflow uploads.

set -euo pipefail

SUBCOMMAND="${1:-}"
case "$SUBCOMMAND" in
plan | apply) ;;
*)
  echo "Usage: ops-apply.sh plan|apply" >&2
  exit 1
  ;;
esac

: "${AWS_REGION:?Set AWS_REGION.}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IAM_DIR="$REPO_ROOT/ops/iam"
MANIFEST="$IAM_DIR/manifest.json"

# Mask the account number before any other output (S-001; the
# existing OIDC preflight in .github/workflows/deploy.yml already
# masks the JWT the same way, before printing anything derived from
# it).
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
echo "::add-mask::${ACCOUNT_ID}"

# Renders one ops/iam/<file> with the two placeholders substituted,
# to stdout — never to a file.
render() {
  sed -e "s/<ACCOUNT_ID>/${ACCOUNT_ID}/g" -e "s/<REGION>/${AWS_REGION}/g" "$IAM_DIR/$1"
}

# Canonicalises a JSON document (stable key order, no incidental
# whitespace differences) so a diff reflects a real difference, not
# AWS's own re-serialization of what it stores.
canon() {
  jq -S .
}

DEPLOY_DOCS="$(jq -c '.documents[] | select(.kind == "permissions" or .kind == "trust")' "$MANIFEST")"

ANY_DIFF=0
while IFS= read -r doc; do
  file="$(echo "$doc" | jq -r '.file')"
  kind="$(echo "$doc" | jq -r '.kind')"
  role="$(echo "$doc" | jq -r '.role')"
  policy_name="$(echo "$doc" | jq -r '.policyName')"

  target="$(render "$file" | canon)"

  if [ "$kind" = "permissions" ]; then
    current="$(aws iam get-role-policy --role-name "$role" --policy-name "$policy_name" \
      --query PolicyDocument --output json 2>/dev/null | canon || echo "")"
  else
    current="$(aws iam get-role --role-name "$role" \
      --query Role.AssumeRolePolicyDocument --output json 2>/dev/null | canon || echo "")"
  fi

  echo
  echo "== $file (role: $role, kind: $kind) =="
  if [ "$current" = "$target" ]; then
    echo "No difference."
  else
    ANY_DIFF=1
    echo "AWS holds:"
    if [ -n "$current" ]; then echo "$current"; else echo "(nothing — $kind document not yet applied)"; fi
    echo "ops/iam/$file renders to:"
    echo "$target"
  fi

  if [ "$SUBCOMMAND" = "plan" ] && [ "$kind" = "permissions" ]; then
    stray="$(aws iam list-role-policies --role-name "$role" --query PolicyNames --output json |
      jq -r --arg name "$policy_name" '[.[] | select(. != $name)] | .[]')"
    if [ -n "$stray" ]; then
      echo "FAIL: role '$role' carries an inline policy not named '$policy_name' in ops/iam/manifest.json:" >&2
      echo "$stray" >&2
      exit 1
    fi
  fi

  if [ "$SUBCOMMAND" = "apply" ] && [ "$current" != "$target" ]; then
    rendered="$(render "$file")"
    if [ "$kind" = "permissions" ]; then
      aws iam put-role-policy --role-name "$role" --policy-name "$policy_name" \
        --policy-document "$rendered" >/dev/null
    else
      aws iam update-assume-role-policy --role-name "$role" \
        --policy-document "$rendered" >/dev/null
    fi
    echo "Applied."
  fi
done <<<"$DEPLOY_DOCS"

if [ "$SUBCOMMAND" = "apply" ] && [ "$ANY_DIFF" = "0" ]; then
  echo
  echo "Nothing changed — all four documents already match ops/iam/."
fi
