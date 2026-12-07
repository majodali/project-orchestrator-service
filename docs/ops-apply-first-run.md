# The first apply end to end, and its deploys after

Reader: the reviewer of node P2-N233's check node (C1b, criterion 11
of
[the IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md)),
and the owner. Written by task T1013. Recorded from the real runs
below, read with `gh run view --log`, not assumed — recorded whichever
way it falls (RU-019), and it falls: the apply ran end to end, the
production deploy after it passed, the next preview deploy passed,
and the account number reached no log line this script printed.

## The run

[`Ops apply` run 47585969278](https://github.com/majodali/project-orchestrator-service/actions/runs/47585969278),
on `main`, ran seven times in all as the owner's bootstrap and a
stray inline policy were fixed by hand (D578, D587; the node's own
note). The seventh attempt is the one that applied:

- **Plan** (job 146370408468, 2026-12-07T01:09:28Z–...37Z) assumed
  `AWS_OPS_READ_ROLE_ARN` and printed a diff for all four deploy-role
  documents. Three showed **No difference**. One did not —
  `preview-deploy-role.policy.json`'s `HeldStateMirrorEventSourceMappingManagement`
  statement:

  |                               | AWS held                                                                                                                             | `ops/iam/preview-deploy-role.policy.json` renders to |
  | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
  | Condition                     | `StringLike`: `{"lambda:FunctionArn": "arn:aws:lambda:us-west-2:<ACCOUNT_ID>:function:project-orchestrator-service-preview-*:live"}` | `ArnLike`: the same key and value                    |
  | Action, Effect, Resource, Sid | unchanged                                                                                                                            | unchanged                                            |

  Everything else about the statement — its action list, `Effect:
Allow`, `Resource: "*"`, `Sid` — was identical; only the condition
  operator differed, `StringLike` in AWS against this repository's
  own `ArnLike` (P2-N195's fix landing in the file before the first
  apply ran). The `plan` step itself never fails on a found
  difference — only on a stray inline policy, which this run did not
  have — so it exited 0.

- **Apply** (job 146370405841, 2026-12-07T03:19:20Z–...29Z, after the
  owner approved the `operations` environment, D598) assumed
  `AWS_OPS_ROLE_ARN` and re-ran the same diff. The same three
  documents still showed **No difference**; for
  `preview-deploy-role.policy.json` it ran
  `iam:PutRolePolicy` and printed **Applied.** at 03:19:29Z. Reading
  the role back afterward (not run by this script; confirmed by the
  next two runs below actually exercising it) is what "after" in the
  table above now means in AWS.

## Nothing printed names the account number

Both jobs' full logs (`gh run view --job=<id> --log`) contain the
literal account number exactly once each — in
`aws-actions/configure-aws-credentials`'s own `with:` input echo of
`role-to-assume`, the same place `AWS_DEPLOY_ROLE_ARN` already prints
it in every `deploy.yml` and `oidc-preflight.yml` run (`docs/runbook.md`,
the note on `AWS_DEPLOY_ROLE_ARN` under "CI deploy prerequisites"); an
ARN is not a secret value in the sense S-001 governs, the same
reasoning already applied there. Everywhere `scripts/ops-apply.sh`
itself prints the account number — the diff output above included —
it is masked to `***` by the `::add-mask::` emitted before any other
output; grep for the real account number across either job's full log
finds that one `role-to-assume:` line and nothing else.

## The deploys after

- **Production.** The next `Deploy` run after the apply (03:19Z) is
  [run 47746078636](https://github.com/majodali/project-orchestrator-service/actions/runs/47746078636)
  (2026-12-07T03:59:30Z, PR #186's merge) — `success`, with the
  boundary attached to `project-orchestrator-service-deploy` the
  whole time.
- **Preview.** [Run 47753177314](https://github.com/majodali/project-orchestrator-service/actions/runs/47753177314)
  (2026-12-07T05:00:44Z–05:03Z) — `success`, dispatched by the
  attached assistant (D630) as the next preview deploy after the
  apply, with the boundary attached to
  `project-orchestrator-service-preview-deploy` throughout.

Neither deploy's own logs needed inspecting for the account number:
neither script this node touches runs inside them, and `deploy.yml`
and `preview.yml` already mask it where `oidc-preflight.yml`'s own
section of this runbook documents (unchanged by this node).

## References

[The IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md),
criterion 11; D578, D587, D598, D630; RU-019; S-001.
`.github/workflows/ops-apply.yml`; `scripts/ops-apply.sh`;
`docs/runbook.md`, O11.
