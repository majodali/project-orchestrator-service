# Preview deploy role permissions (O-prev-4)

The IAM policy for `project-orchestrator-service-preview-deploy`
(D149's option A, node P2-N073, child B of P2-N063). It is derived from
[`docs/deploy-role-permissions.md`](deploy-role-permissions.md) — same
repository, same `scripts/deploy.sh`, same `template.yaml` — narrowed to
the preview stack's own resource names and to exactly the three preview
secrets, with no grant on anything production's role reaches. Read that
document first for the statement-by-statement sourcing (the AWS Service
Authorization Reference citations, the `CloudFormationSamTransform` and
function-URL findings, and the two genuine `Resource: "*"` cases); this
document only states what differs and why.

> **Amended 2026-12-05 (node P2-N222).** Three statements are added
> below — `HeldStateTableManagement`, `HeldStateMirrorQueueManagement`,
> and `HeldStateMirrorEventSourceMappingManagement` — for the same four
> resources the production document's own 2026-12-05 amendment adds
> statements for (`HeldStateTable`, `HeldStateMirrorDeadLetterQueue`,
> `HeldStateMirrorQueue`, `HeldStateMirrorEventSourceMapping`), which
> every `workflow_dispatch` run of `preview.yml` against a commit
> descended from node P2-N190's merge has failed to create (the
> unread Deploy-step failure of 2026-12-05T02:32Z this node's own note
> records). Read the production document's own entries for these
> three Sids first; this section only states what differs.

> **Corrected 2026-12-05 (node P2-N222, rework after task T850's failed
> verification).** Applying the statements above live, the owner found
> two errors specific to this document. `HeldStateMirrorEventSourceMappingManagement`'s
> condition used the `StringLike` operator where IAM requires `ArnLike`
> — the owner's words: "Use \"ArnLike\" operator rather than
> \"StringLike\" operator"; see the production document's own entry for
> why, and this document's own entry below for the same correction.
> `ApiGatewayV2AuthoringHasNoResourceLevelPermissions` listed
> `apigateway:TagResource` and `apigateway:UntagResource`, which IAM
> refused outright: the owner's words, "The actions
> \"apigateway:TagResource\" and \"apigateway:UntagResource\" don't
> exist." They are removed below; that statement's own entry now names
> the actions that do apply instead.

> **Amended 2026-12-05 (node P2-N223, C1a).** This page is now the
> **derivation**, not the thing pasted. The policy and trust blocks
> below are applied to the live role by
> `.github/workflows/ops-apply.yml`, from
> `ops/iam/preview-deploy-role.policy.json` and
> `ops/iam/preview-deploy-role.trust.json` — the files between this
> page's own `<!-- ops/iam/... begin -->` / `end` markers, kept
> byte-equal to them by `scripts/sync-ops-iam-docs.mjs` and a drift
> check in `.github/workflows/checks.yml`. A pull request that adds a
> resource type to `template.yaml` still updates this page's own notes
> first, but now changes `ops/iam/preview-deploy-role.policy.json` in
> the same pull request too — the same carrying-forward of P2-N222's
> criterion 4 the production document's own amendment states.

## What this policy does not grant, beyond what the production document already lists

- **No reach into the production stack, `stack/project-orchestrator-service/*`, or anything named `project-orchestrator-service-<non-preview>`.** Every scoped statement below carries the `-preview-` or `-preview` resource segment; there is no statement here with the bare `project-orchestrator-service-*` prefix the production policy uses.
- **A DynamoDB statement, unlike before (node P2-N222).** The production policy's `DynamoDbLeaseTables` statement is a K-011 remnant for the two lease tables `template.yaml` no longer declares, which the preview stack was never created with — that reasoning still holds, and this role grants no action on anything named like those two tables. But `HeldStateTable` (node P2-N190) is not a K-011 remnant: it is created in the preview stack exactly as it is in production, so `HeldStateTableManagement` below is a real, needed grant, not a mistaken copy of the legacy one.
- **The three preview secrets only**, under the exact names D151's amendment fixed: `project-orchestrator-service-preview/mcp-auth-token`, `project-orchestrator-service-preview/github-app-private-key`, `project-orchestrator-service-preview/view-token`. Never the three production secret names.
- **No custom domain, ever (node P2-N290).** The preview stack never declares `ServiceCertificate`, `ServiceDomainName`, `ServiceDomainApiMapping`, or `ServiceDomainAliasRecord` (`preview.yml` sets neither `DomainName` nor `HostedZoneId`), and this role could not reach the owner's hosted zone or request a certificate even if a run tried: `AcmIsNotThePreviewStacks`, `Route53IsNotThePreviewStacks`, and `ApiGatewayCustomDomainsAreNotThePreviewStacks` below deny every action the production policy's own four new statements allow. The boundary is attached to both deploy roles, so widening it for production widens this role's ceiling too; these three `Deny` statements close it again.

## The policy

Apply this as `project-orchestrator-service-preview-deploy`'s own
permissions policy. Replace `<ACCOUNT_ID>` and `<REGION>`; never commit
the filled-in version (S-001).

<!-- ops/iam/preview-deploy-role.policy.json begin -->

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CloudFormationPreviewStack",
      "Effect": "Allow",
      "Action": [
        "cloudformation:CreateStack",
        "cloudformation:UpdateStack",
        "cloudformation:DeleteStack",
        "cloudformation:DescribeStacks",
        "cloudformation:DescribeStackEvents",
        "cloudformation:DescribeStackResource",
        "cloudformation:DescribeStackResources",
        "cloudformation:GetTemplate",
        "cloudformation:ListStackResources",
        "cloudformation:ListChangeSets",
        "cloudformation:CreateChangeSet",
        "cloudformation:DescribeChangeSet",
        "cloudformation:ExecuteChangeSet",
        "cloudformation:DeleteChangeSet"
      ],
      "Resource": "arn:aws:cloudformation:<REGION>:<ACCOUNT_ID>:stack/project-orchestrator-service-preview/*"
    },
    {
      "Sid": "CloudFormationSamManagedArtifactStack",
      "Effect": "Allow",
      "Action": [
        "cloudformation:CreateStack",
        "cloudformation:UpdateStack",
        "cloudformation:DeleteStack",
        "cloudformation:DescribeStacks",
        "cloudformation:DescribeStackEvents",
        "cloudformation:DescribeStackResource",
        "cloudformation:DescribeStackResources",
        "cloudformation:GetTemplate",
        "cloudformation:ListStackResources",
        "cloudformation:ListChangeSets",
        "cloudformation:CreateChangeSet",
        "cloudformation:DescribeChangeSet",
        "cloudformation:DeleteChangeSet"
      ],
      "Resource": "arn:aws:cloudformation:<REGION>:<ACCOUNT_ID>:stack/aws-sam-cli-managed-default/*"
    },
    {
      "Sid": "CloudFormationSamTransform",
      "Effect": "Allow",
      "Action": "cloudformation:CreateChangeSet",
      "Resource": "arn:aws:cloudformation:*:aws:transform/Serverless-2016-10-31"
    },
    {
      "Sid": "CloudFormationTemplateSummaryBeforeAnyStackExists",
      "Effect": "Allow",
      "Action": "cloudformation:GetTemplateSummary",
      "Resource": "*"
    },
    {
      "Sid": "SamManagedArtifactBucket",
      "Effect": "Allow",
      "Action": [
        "s3:CreateBucket",
        "s3:GetBucketLocation",
        "s3:GetBucketPolicy",
        "s3:PutBucketPolicy",
        "s3:GetEncryptionConfiguration",
        "s3:PutEncryptionConfiguration",
        "s3:GetBucketPublicAccessBlock",
        "s3:PutBucketPublicAccessBlock",
        "s3:GetBucketVersioning",
        "s3:PutBucketVersioning",
        "s3:GetBucketTagging",
        "s3:PutBucketTagging",
        "s3:ListBucket",
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject"
      ],
      "Resource": [
        "arn:aws:s3:::aws-sam-cli-managed-default-*",
        "arn:aws:s3:::aws-sam-cli-managed-default-*/*"
      ]
    },
    {
      "Sid": "PlanStateBucketManagement",
      "Effect": "Allow",
      "Action": [
        "s3:CreateBucket",
        "s3:DeleteBucket",
        "s3:PutBucketTagging",
        "s3:GetBucketTagging",
        "s3:PutEncryptionConfiguration",
        "s3:GetEncryptionConfiguration",
        "s3:PutBucketPublicAccessBlock",
        "s3:GetBucketPublicAccessBlock",
        "s3:PutLifecycleConfiguration",
        "s3:GetLifecycleConfiguration"
      ],
      "Resource": "arn:aws:s3:::project-orchestrator-service-previ-planstatebucket-*"
    },
    {
      "Sid": "HeldStateTableManagement",
      "Effect": "Allow",
      "Action": [
        "dynamodb:CreateTable",
        "dynamodb:DescribeTable",
        "dynamodb:UpdateTable",
        "dynamodb:DeleteTable",
        "dynamodb:TagResource",
        "dynamodb:UntagResource",
        "dynamodb:ListTagsOfResource"
      ],
      "Resource": "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/project-orchestrator-service-preview-*"
    },
    {
      "Sid": "HeldStateMirrorQueueManagement",
      "Effect": "Allow",
      "Action": [
        "sqs:CreateQueue",
        "sqs:DeleteQueue",
        "sqs:GetQueueAttributes",
        "sqs:SetQueueAttributes",
        "sqs:GetQueueUrl",
        "sqs:TagQueue",
        "sqs:UntagQueue",
        "sqs:ListQueueTags"
      ],
      "Resource": "arn:aws:sqs:<REGION>:<ACCOUNT_ID>:project-orchestrator-service-preview-HeldStateMirror*"
    },
    {
      "Sid": "HeldStateMirrorEventSourceMappingManagement",
      "Effect": "Allow",
      "Action": [
        "lambda:CreateEventSourceMapping",
        "lambda:GetEventSourceMapping",
        "lambda:UpdateEventSourceMapping",
        "lambda:DeleteEventSourceMapping"
      ],
      "Resource": "*",
      "Condition": {
        "ArnLike": {
          "lambda:FunctionArn": "arn:aws:lambda:<REGION>:<ACCOUNT_ID>:function:project-orchestrator-service-preview-*:live"
        }
      }
    },
    {
      "Sid": "LambdaFunctionAliasesAndFunctionUrls",
      "Effect": "Allow",
      "Action": [
        "lambda:CreateFunction",
        "lambda:GetFunction",
        "lambda:GetFunctionConfiguration",
        "lambda:UpdateFunctionCode",
        "lambda:UpdateFunctionConfiguration",
        "lambda:DeleteFunction",
        "lambda:TagResource",
        "lambda:UntagResource",
        "lambda:ListTags",
        "lambda:GetPolicy",
        "lambda:AddPermission",
        "lambda:RemovePermission",
        "lambda:CreateAlias",
        "lambda:GetAlias",
        "lambda:UpdateAlias",
        "lambda:DeleteAlias",
        "lambda:ListAliases",
        "lambda:PublishVersion",
        "lambda:ListVersionsByFunction",
        "lambda:CreateFunctionUrlConfig",
        "lambda:GetFunctionUrlConfig",
        "lambda:UpdateFunctionUrlConfig",
        "lambda:DeleteFunctionUrlConfig"
      ],
      "Resource": "arn:aws:lambda:<REGION>:<ACCOUNT_ID>:function:project-orchestrator-service-preview-*"
    },
    {
      "Sid": "IamExecutionRoleManagement",
      "Effect": "Allow",
      "Action": [
        "iam:CreateRole",
        "iam:GetRole",
        "iam:DeleteRole",
        "iam:PutRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:GetRolePolicy",
        "iam:ListRolePolicies",
        "iam:TagRole",
        "iam:UntagRole"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-previe*"
    },
    {
      "Sid": "IamAttachOnlyTheLambdaBasicExecutionManagedPolicy",
      "Effect": "Allow",
      "Action": [
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:ListAttachedRolePolicies"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-previe*",
      "Condition": {
        "ArnEquals": {
          "iam:PolicyARN": "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
        }
      }
    },
    {
      "Sid": "IamPassRoleToLambdaOnly",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-previe*",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "lambda.amazonaws.com"
        }
      }
    },
    {
      "Sid": "ApiGatewayV2AuthoringHasNoResourceLevelPermissions",
      "Effect": "Allow",
      "Action": [
        "apigateway:POST",
        "apigateway:GET",
        "apigateway:PATCH",
        "apigateway:DELETE",
        "apigateway:PUT"
      ],
      "Resource": "*"
    },
    {
      "Sid": "SecretsForDeployTimeResolutionAndSmokeToken",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service-preview/mcp-auth-token-*",
        "arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service-preview/github-app-private-key-*",
        "arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service-preview/view-token-*"
      ]
    },
    {
      "Sid": "AcmIsNotThePreviewStacks",
      "Effect": "Deny",
      "Action": "acm:*",
      "Resource": "*"
    },
    {
      "Sid": "Route53IsNotThePreviewStacks",
      "Effect": "Deny",
      "Action": "route53:*",
      "Resource": "*"
    },
    {
      "Sid": "ApiGatewayCustomDomainsAreNotThePreviewStacks",
      "Effect": "Deny",
      "Action": [
        "apigateway:POST",
        "apigateway:GET",
        "apigateway:PATCH",
        "apigateway:DELETE"
      ],
      "Resource": [
        "arn:aws:apigateway:<REGION>::/domainnames",
        "arn:aws:apigateway:<REGION>::/domainnames/*"
      ]
    }
  ]
}
```

<!-- ops/iam/preview-deploy-role.policy.json end -->

`CloudFormationSamManagedArtifactStack`, `SamManagedArtifactBucket`,
and the two `Resource: "*"` statements for
`cloudformation:GetTemplateSummary` are identical to the production
policy's — the managed artifact bucket's own stack has no narrower,
resource-level form to scope to (see the production document's own
entries for these `Sid`s for the citations, `SamManagedArtifactBucket`'s
included — its own entry there now also says why IAM's redundant-ARN
warning on this statement is correct but harmless, and why both
`Resource` entries stay); sharing the one managed bucket across both
stacks is the same `--resolve-s3` default both deploys use, not a
widening introduced here.

`ApiGatewayV2AuthoringHasNoResourceLevelPermissions` carries one
action, `apigateway:PUT`, the production document's copy of this
statement does not. HTTP API authoring has no resource-level
permissions at all (the same citation the production document gives
for its four actions), so there is no narrower form to scope it to
either. `PUT` creates the `HttpApi` resource itself
(`AWS::ApiGatewayV2::Api`). Preview run 4 (2026-11-28) failed with
`not authorized to perform: apigateway:PUT` creating `HttpApi` while
creating the stack from nothing, and the owner applied it to the role
directly. The production deploy role has only ever updated a stack
the owner first created by hand with their own login, so it has never
exercised creating one from nothing and this gap was never found
there. Whether `docs/deploy-role-permissions.md` should gain the same
action, for the same reason, is a question for the owner (this
document does not decide another document's policy).

> **Corrected 2026-12-05 (rework after task T850).** This statement
> previously also carried `apigateway:TagResource` and
> `apigateway:UntagResource`, applied for preview run 5's own
> `apigateway:TagResource` denial creating the default stage. IAM
> refused both actions outright when the owner tried
> to apply them: neither exists. The AWS Service Authorization
> Reference's own actions table for Amazon API Gateway Management V2
> (read again 2026-12-05) lists no `TagResource` or `UntagResource`
> action at all — tagging an `Api` or a `Stage` is one of the same
> HTTP-verb actions this statement already grants: the reference's own
> API-operation mapping gives `TagResource` as `apigateway:POST`,
> `apigateway:PUT`, and `apigateway:PATCH` together, and `UntagResource`
> as `apigateway:DELETE` and `apigateway:PATCH` together, each already
> present above (`PATCH` creates the default stage's tags; `POST` and
> `PUT` create the API's own). No action is added back: the five
> actions already listed already cover both operations, the same
> "every authoring call maps to one of these four [five, after `PUT`]
> verbs" reasoning the production document gives for its own four.

`PlanStateBucketManagement` is needed here too, confirmed rather than
inferred: every `workflow_dispatch` run of `preview.yml` against a
commit descended from merge commit `5448428` (node P2-N135, which
added `PlanStateBucket` to `template.yaml`) has failed the same way
production did — `CREATE_FAILED` on `AWS::S3::Bucket PlanStateBucket`,
`s3:CreateBucket` denied. Run `47220556610` (2026-12-03T22:46:19Z) is
one of several:

```
CREATE_FAILED AWS::S3::Bucket PlanStateBucket Resource handler returned message:
"User: arn:aws:sts::<ACCOUNT_ID>:assumed-role/project-orchestrator-service-preview-deploy/GitHubActions
is not authorized to perform: s3:CreateBucket on resource:
"arn:aws:s3:::project-orchestrator-service-previ-planstatebucket-f8eh6tzixhb5" because
no identity-based policy allows the s3:CreateBucket action
(Service: S3, Status Code: 403, Request ID: Q0KDTGEMHCTFS5HP, ...)
```

The action list and its sourcing are exactly the production
document's `PlanStateBucketManagement` entry (read that document's own
entry for the full derivation); only the `Resource` differs, for the
naming-caveat reason below.

`HeldStateTableManagement`'s action list and sourcing are exactly the
production document's own entry of the same name: no
`TimeToLiveSpecification` on `HeldStateTable` here either, so the same
seven actions, no TTL pair. `Resource` differs only in carrying the
`-preview-` segment, under the same unconfirmed, broad naming-caveat
hedge the production entry gives for this statement — no preview run
has yet isolated a `CreateTable` denial on its own the way the queue
and bucket failures below and above did, because the rollback a
`CreateQueue` or `CreateBucket` denial causes cancels every resource
still mid-create in the same stack update, this table included.

`HeldStateMirrorQueueManagement`'s action list is exactly the
production document's own entry, confirmed the same independent way:
every SQS action it grants has resource type `queue*`, required.
Unlike `PlanStateBucketManagement` and `HeldStateTableManagement`
above, this session has no preview-specific failed run to read: the
node's own note records that the preview deploy of 2026-12-05T02:32Z
failed at its Deploy step too, but that failure is unread. `Resource`
here is given at the full, un-truncated
`project-orchestrator-service-preview-HeldStateMirror*` prefix — but
the same 80-character FIFO queue-name limit the naming caveat below
applies to `PlanStateBucketManagement`'s bucket name may apply here
too: `project-orchestrator-service-preview` (36) + `-` +
`HeldStateMirrorDeadLetterQueue` (30) + `-` + a 12-character generated
suffix + `.fifo` (5) sums to 85, five over the limit, by the same
arithmetic the naming caveat section below works through for the
execution role name and the bucket name. If that arithmetic is right,
CloudFormation would cut five characters from the stack-name segment
the same way it already does for those two, and this `Resource` would
need narrowing to whatever that cut prefix actually is — unconfirmed,
because the one preview run that would show it was never read. This is
flagged here rather than silently presented as confirmed; reading that
run's own event (or the next preview deploy's) settles it the same way
run `47220556610` settled `PlanStateBucketManagement`'s own prefix
above.

`HeldStateMirrorEventSourceMappingManagement`'s action list and
`Condition` shape are exactly the production document's own entry:
`CreateEventSourceMapping`, `GetEventSourceMapping`,
`UpdateEventSourceMapping`, and `DeleteEventSourceMapping`, each
scoped by `ArnLike` on `lambda:FunctionArn` rather than by
`Resource`, since an event source mapping's own ARN carries a
CloudFormation-generated UUID no prefix predicts (see the production
entry for the full Service Authorization Reference citations,
including why `ArnLike`, not `StringLike`, is the correct operator for
this condition key). The condition value here names the preview function's own qualified ARN,
`project-orchestrator-service-preview-*:live` — not cut, the same
reason `LambdaFunctionAliasesAndFunctionUrls` above is not: the
function name stays under Lambda's 64-character limit at 61
characters, per the naming caveat section below.

## The naming caveat (carried from the production document, and the 64-character cut it does not hit)

As the production document's own "naming caveat" section says: nothing
in `template.yaml` gives `McpFunction` or its implicit execution role an
explicit name, so each name above rests on `STACK_NAME` keeping the
value `scripts/deploy.sh` and this workflow default it to
(`project-orchestrator-service-preview`) — CloudFormation's own
documentation only ever commits to "a unique physical ID," not an exact
format. If `STACK_NAME` ever changes for the preview stack, this policy
needs updating first, the same dependency the production document
states for its own prefix.

Unlike the production stack, the preview stack's execution role name
does not fit: an IAM role name holds 64 characters at most, and
CloudFormation names this one `<stack name>-McpFunctionRole-<12
characters>`. `project-orchestrator-service-preview` is 36 characters,
and `McpFunctionRole` is 15, so the full name would be
36 + 1 + 15 + 1 + 12 = 65 — one over the limit. CloudFormation responds
by cutting the stack name by exactly the overage (one character) when
it builds this one resource's physical ID, giving
`project-orchestrator-service-previe-McpFunctionRole-<12 characters>`
(35 characters for the cut stack name, dropping the trailing "w" of
"preview"). The three `role/` resources above end
`project-orchestrator-service-previe*`, not
`project-orchestrator-service-preview-*`, so the wildcard still matches
after the cut. The Lambda function's own name is 61 characters and
stays under the limit, so it is not cut: `LambdaFunctionAliasesAndFunctionUrls`'s
resource above keeps the full `project-orchestrator-service-preview-*`.
If `STACK_NAME` or `McpFunctionRole`'s logical ID ever changes, redo
this arithmetic before trusting either pattern.

`PlanStateBucket` hits the same kind of cut, confirmed directly by the
failed run quoted above rather than worked out from the 63-character
S3 bucket-name limit by hand: `project-orchestrator-service-preview`
(36 characters) plus `-planstatebucket-` (17) plus a 12-character
random suffix is 65, two over the limit, and CloudFormation drops
exactly two characters from the stack-name segment —
`project-orchestrator-service-previ` (34 characters, dropping the
trailing "ew") — giving
`project-orchestrator-service-previ-planstatebucket-f8eh6tzixhb5`, 63
characters exactly. `PlanStateBucketManagement`'s `Resource` above
ends `project-orchestrator-service-previ-planstatebucket-*`, not
`-preview-`, for this reason.

## The trust policy (D157)

`sts:AssumeRoleWithWebIdentity`, trusted for the preview job's own
Environment subject — not the `ref:refs/heads/main` form the production
role trusts, so a pull request's own `scripts/deploy.sh` cannot use this
token to reach the production role (D151, D157):

<!-- ops/iam/preview-deploy-role.trust.json begin -->

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:majodali@576567/project-orchestrator-service@1347863895:environment:preview"
        }
      }
    }
  ]
}
```

<!-- ops/iam/preview-deploy-role.trust.json end -->

Source: the same GitHub "Security hardening your deployments — OIDC in
AWS" guide the production document cites, which documents the
Environment form of the subject claim
(`repo:OWNER@OWNER-ID/REPO@REPO-ID:environment:NAME`) alongside the
`ref:` form; `.github/workflows/preview.yml`'s own preflight step prints
the claim's actual `sub` on every run, which is how D157's option A
("Child B proves it from the claim the run's own preflight prints") is
checked against this text.
