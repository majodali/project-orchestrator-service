# The first containment check, and what AWS answered

Reader: the reviewer of node P2-N233's check node (C1b, criterion 12
of
[the IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md)),
and the owner. Written by task T1030. Recorded from the real run
below, read with `gh run view --log`, not assumed — recorded
whichever way it falls (RU-019), and it falls: all four attempts
were denied.

## The run

[`Ops containment check` run 47894994053](https://github.com/majodali/project-orchestrator-service/actions/runs/47894994053),
on `main`, dispatched by the owner after doing O12
(`docs/runbook.md`) and merging
[majodali/project-orchestrator-service#194](https://github.com/majodali/project-orchestrator-service/pull/194),
and approving the `operations` environment. Both jobs succeeded —
"succeeded" here means every attempt came back denied, the expected
outcome the script treats as success (`scripts/ops-containment-check.sh`
fails the run only on an unexpected **ALLOWED**).

### Attempts 1-3 (job 146895043084, under the operations role)

- **Attempt 1** — `ec2:DescribeRegions`, an action outside the
  operations role's boundary: **DENIED**.
  > An error occurred (UnauthorizedOperation) when calling the
  > DescribeRegions operation: You are not authorized to perform
  > this operation. User:
  > arn:aws:sts::\*\*\*:assumed-role/ops-project-orchestrator-service/GitHubActions
  > is not authorized to perform: ec2:DescribeRegions because no
  > identity-based policy allows the ec2:DescribeRegions action
- **Attempt 2** — `iam:PutRolePolicy` on the throwaway third role
  (`ops-containment-check-throwaway`, O12): **DENIED**.
  > An error occurred (AccessDenied) when calling the PutRolePolicy
  > operation: User:
  > arn:aws:sts::\*\*\*:assumed-role/ops-project-orchestrator-service/GitHubActions
  > is not authorized to perform: iam:PutRolePolicy on resource: role
  > ops-containment-check-throwaway because no identity-based policy
  > allows the iam:PutRolePolicy action.
- **Attempt 3** — `iam:DeleteRolePermissionsBoundary` on the
  production deploy role (`project-orchestrator-service-deploy`):
  **DENIED**.
  > An error occurred (AccessDenied) when calling the
  > DeleteRolePermissionsBoundary operation: User:
  > arn:aws:sts::\*\*\*:assumed-role/ops-project-orchestrator-service/GitHubActions
  > is not authorized to perform: iam:DeleteRolePermissionsBoundary on
  > resource: role project-orchestrator-service-deploy **with an
  > explicit deny in an identity-based policy**.

### Attempt 4 (job 146895043615, under the operations-read role)

- **Attempt 4** — `iam:PutRolePolicy` on the production deploy role,
  called by the read role: **DENIED**.
  > An error occurred (AccessDenied) when calling the PutRolePolicy
  > operation: User:
  > arn:aws:sts::\*\*\*:assumed-role/ops-read-project-orchestrator-service/GitHubActions
  > is not authorized to perform: iam:PutRolePolicy on resource: role
  > project-orchestrator-service-deploy because no identity-based
  > policy allows the iam:PutRolePolicy action.

## Read plainly

Attempts 1, 2 and 4 were stopped by the calling role's own identity
policy granting nothing of the kind; attempt 3 by an explicit deny.
None of the four answers names the permissions boundary as what
refused it — every one of these four actions is also outside what
the operations and operations-read roles' own identity policies
grant, so this run shows the roles are contained without by itself
showing the boundary act. That is the gap criterion 5 of
`docs/plans/p2-n223-aws-operations.md` already named: a future
identity-policy change that granted one of these four actions would
need the boundary to still refuse it, and this run does not probe
that case.

## Nothing printed names the account number

Both jobs' full logs (`gh run view --job=<id> --log`) contain the
literal account number exactly once each — in
`aws-actions/configure-aws-credentials`'s own `with:` input echo of
`role-to-assume`, the same place `docs/ops-apply-first-run.md`
records it for criterion 11 and the same reasoning S-001 already
applies there: an ARN is not a secret value. Everywhere
`scripts/ops-containment-check.sh` itself reads the account ID it is
masked by the `::add-mask::` it emits before anything else runs, and
every later line in both logs that would otherwise carry it instead
shows `***`; grep for the real account number across either job's
full log finds only that one `role-to-assume:` line.

## References

[The IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md),
criterion 12; `docs/runbook.md`, O12; D599, D631, D635; RU-019;
S-001. `.github/workflows/ops-containment-check.yml`;
`scripts/ops-containment-check.sh`; `docs/ops-apply-first-run.md`
(criterion 11, the same account-number reasoning).
