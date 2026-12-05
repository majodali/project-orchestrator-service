# The operations boundary, checked statement by statement

Reader: the reviewer of P2-N232's check node, and the owner at O11.
Written by the `execute` task that wrote `ops/iam/operations-boundary.policy.json`
(P2-N232, criterion 7 of
[the IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md)).
No session dispatched to build this holds AWS credentials, so this is a
desk comparison of the JSON files in `ops/iam/` against each other, not
a result read from AWS — recorded whichever way it falls (RU-019), and
it falls: the boundary admits every statement both deploy-role policies
carry, and it excludes all three named classes.

## Does the boundary admit every statement both deploy-role policies carry?

Every `Sid` below is read from `ops/iam/deploy-role.policy.json` and
`ops/iam/preview-deploy-role.policy.json`. "Admitted" means the
boundary's own `Allow` carries the same action under a `Resource` that
is `"*"` or, for the IAM actions, the shared prefix both deploy roles'
names fall under.

| Deploy-role statement (`Sid`)                                                                                                                                                                                 | Actions                                                                                                                                                                                                                     | Boundary statement                             | Admitted?                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CloudFormationServiceStack`, `CloudFormationSamManagedArtifactStack`, `CloudFormationSamTransform`, `CloudFormationTemplateSummaryBeforeAnyStackExists` (`CloudFormationPreviewStack` in the preview policy) | 14 `cloudformation:*` actions, `CreateChangeSet` on the transform, `GetTemplateSummary` on `"*"`                                                                                                                            | `CloudFormationActionsBothDeployPoliciesCarry` | Yes — same 15 actions, `Resource: "*"`                                                                                                                                                                     |
| `SamManagedArtifactBucket`, `PlanStateBucketManagement`                                                                                                                                                       | 19 `s3:*` actions                                                                                                                                                                                                           | `S3ActionsBothDeployPoliciesCarry`             | Yes — same 19 actions, `Resource: "*"`                                                                                                                                                                     |
| `LambdaFunctionAliasesAndFunctionUrls`, `HeldStateMirrorEventSourceMappingManagement`                                                                                                                         | 27 `lambda:*` actions                                                                                                                                                                                                       | `LambdaActionsBothDeployPoliciesCarry`         | Yes — same 27 actions, `Resource: "*"`                                                                                                                                                                     |
| `DynamoDbLeaseTables`, `HeldStateTableManagement`                                                                                                                                                             | 9 `dynamodb:*` actions                                                                                                                                                                                                      | `DynamoDbActionsBothDeployPoliciesCarry`       | Yes — same 9 actions, `Resource: "*"`                                                                                                                                                                      |
| `HeldStateMirrorQueueManagement`                                                                                                                                                                              | 8 `sqs:*` actions                                                                                                                                                                                                           | `SqsActionsBothDeployPoliciesCarry`            | Yes — same 8 actions, `Resource: "*"`                                                                                                                                                                      |
| `ApiGatewayV2AuthoringHasNoResourceLevelPermissions`                                                                                                                                                          | `POST`, `GET`, `PATCH`, `DELETE` (production); the same four plus `PUT` (preview)                                                                                                                                           | `ApiGatewayActionsBothDeployPoliciesCarry`     | Yes — all five actions, `Resource: "*"`                                                                                                                                                                    |
| `SecretsForDeployTimeResolutionAndSmokeToken`                                                                                                                                                                 | `secretsmanager:GetSecretValue`                                                                                                                                                                                             | `SecretsManagerActionBothDeployPoliciesCarry`  | Yes — same action, `Resource: "*"`                                                                                                                                                                         |
| `IamExecutionRoleManagement`, `IamAttachOnlyTheLambdaBasicExecutionManagedPolicy`, `IamPassRoleToLambdaOnly`                                                                                                  | `iam:CreateRole`, `GetRole`, `DeleteRole`, `PutRolePolicy`, `DeleteRolePolicy`, `GetRolePolicy`, `ListRolePolicies`, `TagRole`, `UntagRole`, `AttachRolePolicy`, `DetachRolePolicy`, `ListAttachedRolePolicies`, `PassRole` | `IamActionsScopedToTheServicesOwnRolePrefix`   | Yes — same 13 actions, `Resource` is `role/project-orchestrator-service-*`, which both deploy-role names (`...-deploy`, `...-preview-deploy`) match, the same prefix those three statements themselves use |

Every action either document's policy grants appears in the table
above under some row; none is left out. The boundary statement
`IamActionsScopedToTheServicesOwnRolePrefix` also carries
`iam:UpdateAssumeRolePolicy`, which neither deploy-role policy grants —
added only because the operations role's own identity policy
(`ops/iam/operations-role.policy.json`) needs it to write the two
trust documents, and the boundary applies to that role too (_The
documents under `ops/iam/`_ fixes which four files the workflow
applies; the trust files are two of them).

## Does it exclude the three classes?

1. **Any `iam:` write on a role outside `project-orchestrator-service-*`.**
   `IamActionsScopedToTheServicesOwnRolePrefix` is the only boundary
   statement granting an `iam:` write, and its `Resource` is the
   literal prefix `arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-*`.
   A role named anything else — including the operations role's own
   name, `ops-project-orchestrator-service`, and the read role's,
   `ops-read-project-orchestrator-service`, deliberately shaped
   outside this prefix (see `docs/runbook.md`, O11, "Why the operations
   roles are not named like a deploy role") — does not match that
   `Resource`, so no statement in this policy admits a write there. No
   other boundary statement names any `iam:` action at all.
2. **Any change to a permissions boundary, or to the boundary policy's
   own versions.** `iam:PutRolePermissionsBoundary` and
   `iam:DeleteRolePermissionsBoundary` appear in no `Allow` statement
   in this file, and `DenyBoundaryChangesEverywhere` denies both
   outright, on every resource — an explicit deny that an identity
   policy's own `Allow` cannot override, not merely an omission.
   `iam:CreatePolicyVersion`, `iam:DeletePolicyVersion`,
   `iam:SetDefaultPolicyVersion` and `iam:DeletePolicy` likewise appear
   in no `Allow` statement, and `DenyBoundaryPolicyVersionAndDeletionChanges`
   denies all four outright on the boundary policy's own ARN.
3. **`sts:AssumeRole`.** It appears in no `Allow` statement in this
   file — the whole design's "a stated way back" bullet in
   [the plan](https://github.com/majodali/project-orchestrator/blob/main/docs/plans/p2-n223-aws-operations.md)
   rests on nothing here ever assuming another role — and
   `DenyAssumeRole` denies it outright on every resource for the same
   belt-and-suspenders reason as the two statements above.

## What this review does not show

That AWS itself enforces this the way this document reasons it does:
C1b's own criteria (11, 12) run the four attempts against a live
account and record what AWS actually answers. This document is the
paper check that comes before that, over the files as written, not a
substitute for it.

## References

[The IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md),
_The two operations roles and the boundary_, criterion 7;
[the plan](https://github.com/majodali/project-orchestrator/blob/main/docs/plans/p2-n223-aws-operations.md);
RU-019. `ops/iam/deploy-role.policy.json`,
`ops/iam/preview-deploy-role.policy.json`,
`ops/iam/operations-role.policy.json`,
`ops/iam/operations-boundary.policy.json`.
