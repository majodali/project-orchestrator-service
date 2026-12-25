# The first apply end to end, and its deploys after

Reader: the reviewer of node P2-N233's check node (C1b, criterion 11
of
[the IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md)),
and the owner. Written by task T1013. Recorded from the real runs
below, read with `gh run view --log`, not assumed — recorded whichever
way it falls (RU-019), and it falls: the apply ran end to end, the
production deploy after it passed, the next preview deploy passed,
and the account number reached no log line this script printed.

["P2-N290's run"](#p2-n290s-run) below is the same record for node
P2-N290's criterion 10 (the owner's custom domain), added by task
T1290: a second `Ops apply` run, carrying four further statements to
the same two roles.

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

## P2-N290's run

[`Ops apply` run 49357553853](https://github.com/majodali/project-orchestrator-service/actions/runs/49357553853),
triggered by `main`'s push at #242's merge (2026-12-14T18:13:49Z),
carried the owner's domain's four new statements — [the
specification](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n290-owner-domain.md)'s
§2 — to both roles. This is D764's rework record: the boundary was
pasted and the domain's Deploy went on to succeed (node P2-N290's
note), but this run's own record was never written down, which the
sixth verification round (`orchestration/reviews/P2-N290/6-T1285.md`)
found unmet as criterion 10.

- **Plan** (job 151895428557, 2026-12-14T18:14:02Z–...12Z) assumed
  `AWS_OPS_READ_ROLE_ARN` and printed a diff for both policy
  documents (the two trust documents showed **No difference**, as
  before). `deploy-role.policy.json` differed: AWS held the role
  without any of the domain's four statements; the file rendered all
  four, the real hosted zone id (D723) already substituted for the
  placeholder —

  | Sid                                      | Statement                                                                                                                                              |
  | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `AcmCertificateRequestForTheOneDomain`   | `acm:RequestCertificate` on `*`, conditioned on `ValidationMethod DNS` and `DomainNames` the one domain                                                |
  | `AcmCertificateLifecycle`                | `acm:DescribeCertificate`, `DeleteCertificate`, `AddTagsToCertificate`, `ListTagsForCertificate` on `arn:aws:acm:us-west-2:<ACCOUNT_ID>:certificate/*` |
  | `Route53ChangeRecordsInTheOneHostedZone` | `route53:ChangeResourceRecordSets` on the one hosted zone, conditioned on the record names and types                                                   |
  | `Route53ReadsForTheCustomDomain`         | `route53:ListResourceRecordSets`, `GetHostedZone`, `GetChange` on the one hosted zone and `arn:aws:route53:::change/*`                                 |

  `preview-deploy-role.policy.json` differed too: AWS held the role
  without the three denials the specification's §3 adds
  (`AcmIsNotThePreviewStacks`, `Route53IsNotThePreviewStacks`,
  `ApiGatewayCustomDomainsAreNotThePreviewStacks`); the file rendered
  all three. Neither difference is a stray inline policy, so the
  `plan` step exited 0 as before.

- **Apply** (job 151895745360, 2026-12-14T18:15:15Z–...26Z), after
  the owner (`majodali`) approved the `operations` environment —
  `state: approved`, read from the run's own approvals record, the
  same gate D598 names above — assumed `AWS_OPS_ROLE_ARN`, re-ran the
  same diff and ran `iam:PutRolePolicy` for both roles: **Applied.**
  for `deploy-role.policy.json` at 18:15:22Z and for
  `preview-deploy-role.policy.json` at 18:15:25Z. Both trust
  documents again showed **No difference**.

  Both jobs' full logs contain the literal account number exactly
  once each, in the same `role-to-assume` input echo [the section
  above](#nothing-printed-names-the-account-number) names; every
  place `scripts/ops-apply.sh` itself prints it, the diff output
  included, is masked to `***`. Nothing else in either log names it.

  The statements plainly reached AWS by this run, not by hand: the
  stack's later `ServiceCertificate` failures (2026-12-14, before the
  boundary was pasted) and its eventual `UPDATE_COMPLETE` (the
  domain live, 2026-12-17) are the deploy role exercising exactly
  these statements, read in `orchestration/reviews/P2-N290/6-T1285.md`'s
  own account of the stack.

## References

[The IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md),
criterion 11; D578, D587, D598, D630; RU-019; S-001.
`.github/workflows/ops-apply.yml`; `scripts/ops-apply.sh`;
`docs/runbook.md`, O11. [The owner's domain's
specification](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n290-owner-domain.md),
§2 and §3; D713, D723, D762, D764; node P2-N290, criterion 10.
