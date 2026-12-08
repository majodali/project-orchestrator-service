# Deploy role permissions (O7)

This is the IAM policy the owner applies to
`arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-deploy` so
that `scripts/deploy.sh` (`sam build && sam deploy --resolve-s3
--capabilities CAPABILITY_IAM`) runs end to end, plus the promote and
smoke steps child D (node P2-N016) will add on top of it. It answers
**O7** from the
[p2-n012-deploy-from-ci-on-merge plan](https://github.com/majodali/project-orchestrator/blob/main/docs/plans/p2-n012-deploy-from-ci-on-merge.md)
and its
[specification](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n012-deploy-from-ci-on-merge.md).
It does not write or change `scripts/deploy.sh` or `template.yaml`;
it is derived from reading both, resource by resource, on
2026-09-01, against `template.yaml` as it stands on this branch
(after node P2-N015).

> **Amended at the rebuild's milestone 3 (K-011).** `template.yaml`
> no longer declares `LeaseTable` or `PreprodLeaseTable`, and the
> function's execution role no longer carries any `DynamoDBCrudPolicy`.
> The `DynamoDbLeaseTables` statement below is still needed for the
> one stack update that deletes the two tables (`dynamodb:DeleteTable`
> and `DescribeTable`); after that deploy succeeds it grants nothing
> the stack uses and may be removed from the role. The text below is
> otherwise left as written on 2026-09-01.

> **Amended 2026-12-05 (node P2-N222).** Three statements are added
> below — `HeldStateTableManagement`, `HeldStateMirrorQueueManagement`,
> and `HeldStateMirrorEventSourceMappingManagement` — for the four
> resources node P2-N190 added to `template.yaml` (`HeldStateTable`,
> `HeldStateMirrorDeadLetterQueue`, `HeldStateMirrorQueue`,
> `HeldStateMirrorEventSourceMapping`) with no role change, which
> rolled every production deploy since back to the previous commit
> (`ad4689d`, `74c911f`, `16d3544`; `sqs:CreateQueue` denied, quoted in
> full at `HeldStateMirrorQueueManagement`'s own entry below). See each
> statement's own entry for its derivation, and for how it reconciles
> with the first-draft fix the owner already applied live outside this
> document. `test/deployRolePermissionCoverage.test.ts` now fails a
> pull request that adds a resource type here which this document (or
> the preview one) does not yet list a covering statement for, rather
> than leaving that only to the next real deploy.

> **Corrected 2026-12-05 (node P2-N222, rework after task T850's failed
> verification).** Applying the statement above live, the owner found
> one error this document had: `HeldStateMirrorEventSourceMappingManagement`'s
> condition used the `StringLike` operator where IAM requires `ArnLike`.
> The owner's words: "Use \"ArnLike\" operator rather than \"StringLike\"
> operator." See that statement's own entry below for why. IAM also
> warned, without refusing, that `SamManagedArtifactBucket`'s two
> `Resource` entries are redundant with each other; the owner left both
> as applied, and that statement's own entry below now says why, rather
> than leaving the document silent on a warning a future reader would
> otherwise have to re-diagnose.

A pull request that adds a resource type to `template.yaml` updates
this page and names the owner action in `docs/runbook.md` before it
merges (node P2-N188 is the gap that made this a written rule, not
only a practice).

> **Amended 2026-12-05 (node P2-N223, C1a).** This page is now the
> **derivation**, not the thing pasted. The policy and trust blocks
> below are applied to the live role by
> `.github/workflows/ops-apply.yml`, from `ops/iam/deploy-role.policy.json`
> and `ops/iam/deploy-role.trust.json` — the files between this page's
> own `<!-- ops/iam/... begin -->` / `end` markers, kept byte-equal to
> them by `scripts/sync-ops-iam-docs.mjs` and a drift check in
> `.github/workflows/checks.yml`. A pull request that adds a resource
> type to `template.yaml` still updates this page's prose and
> statement-by-statement reasoning first (the rule above, unchanged),
> but now changes `ops/iam/deploy-role.policy.json` in the same pull
> request too — the file, not a console paste, is what
> `docs/runbook.md`'s O11 applies from here on (P2-N222's criterion 4,
> "a pull request that adds a resource type to `template.yaml` updates
> this page," is carried forward as this amendment).

## What this policy does not grant

Read this before applying it, so the blast radius is visible:

- **No data-plane access to either lease table.** `GetItem` /
  `PutItem` / `DeleteItem` on `LeaseTable` or `PreprodLeaseTable`
  belong solely to the Lambda function's own execution role
  (`template.yaml`'s `DynamoDBCrudPolicy` statements), which this
  deploy role creates but never assumes.
- **No message data-plane access to the mirror queues, and no
  read/write access to the held state table's items.**
  `SendMessage` / `ReceiveMessage` / `DeleteMessage` /
  `ChangeMessageVisibility` on `HeldStateMirrorQueue`, and `GetItem` /
  `UpdateItem` on `HeldStateTable`, belong solely to the Lambda
  function's own execution role (`template.yaml`'s
  `ReadWriteMirrorQueue` and `ReadWriteHeldStateTable` statements),
  which this deploy role creates but never assumes — the same split
  the lease-table bullet above states for the two legacy tables (node
  P2-N222).
- **No ability to invoke the function or call its Function URL.**
  Deploying and promoting never requires `lambda:InvokeFunction` or
  `lambda:InvokeFunctionUrl` — the smoke test (child D) calls the
  preprod Function URL over plain HTTPS with the bearer token, not
  through the Lambda API.
- **No IAM reach outside one role-name prefix, and no ability to pass
  a role to anything but Lambda.** `iam:PassRole` carries a condition
  restricting it to `lambda.amazonaws.com`; the role-management
  actions are scoped to names beginning `project-orchestrator-service-`
  (see the naming caveat below). No `iam:CreateUser`,
  `iam:CreateAccessKey`, `iam:CreatePolicy` (managed policies), or
  attachment of any managed policy other than the one Lambda basic
  execution policy this stack's function needs.
- **No CloudFormation reach outside two named stacks** — the
  service's own stack and the SAM-managed artifact-bucket stack (see
  `--resolve-s3` below) — and no S3 reach outside that one managed
  bucket's name prefix.
- **No Secrets Manager reach outside the three secrets this stack's
  dynamic references resolve.** Not the App's installation token, not
  anything else in the account. The third, the web view's token, was
  added by node P2-N021 (see the statement's entry below).
- **No EC2, VPC, networking, billing, or account-management actions**
  of any kind. Nothing here can create a user, alter this role's own
  policies, or touch a resource this stack does not own.

## Sources read this session (2026-09-01)

- AWS SAM developer guide, starting at
  <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-permissions.html>
  and following its links, in particular:
  - `sam deploy` CLI reference —
    <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-deploy.html>
    (`--resolve-s3`, `--capabilities`)
  - Introduction to `sam deploy` —
    <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/using-sam-cli-deploy.html>
    (the managed-bucket naming convention, quoted below)
  - `sam pipeline bootstrap` —
    <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-pipeline-bootstrap.html>
    (confirms the pipeline-execution-role / CloudFormation-execution-role
    split this project deliberately does not use — see below)
  - OIDC authentication with AWS SAM pipelines —
    <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/deploying-with-oidc.html>
  - `sam delete` CLI reference (the "companion stack" pattern) —
    <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-delete.html>
  - SAM CLI troubleshooting ("Failed to create managed resources") —
    <https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-troubleshooting.html>
- AWS Service Authorization Reference (linked from the CloudFormation
  mechanisms topic the permissions page leads to), for the exact
  resource type each action requires:
  - CloudFormation — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudformation.html>
  - Lambda — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_lambda.html>
  - DynamoDB — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html>
  - IAM — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_iam.html>
  - API Gateway Management V2 — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_apigatewayv2.html>
- AWS CloudFormation User Guide, for how CloudFormation names a
  resource that carries no explicit name in the template:
  - `AWS::IAM::Role` (`RoleName`) — <https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-resource-iam-role.html>
  - `AWS::Lambda::Function` (`FunctionName`) — <https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-resource-lambda-function.html>
  - `AWS::DynamoDB::Table` (`TableName`) — <https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-resource-dynamodb-table.html>
  - CloudFormation resource custom naming — <https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/cfn-reference-shared.html>
- GitHub, "Security hardening your deployments" — OIDC in AWS, for
  the trust-policy condition-key shape —
  <https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws>
- Read again 2026-12-05 (node P2-N222), for `HeldStateTableManagement`,
  `HeldStateMirrorQueueManagement`, and
  `HeldStateMirrorEventSourceMappingManagement`:
  - AWS Service Authorization Reference, Amazon SQS — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonsqs.html>
    (every SQS action's own resource type, and the `CreateQueue` /
    `TagQueue` API-operation mapping)
  - AWS Service Authorization Reference, AWS Lambda — <https://docs.aws.amazon.com/service-authorization/latest/reference/list_awslambda.html>
    (the event source mapping actions, the `eventSourceMapping`
    resource type's ARN, and the `lambda:FunctionArn` condition key)
  - The failed run logs quoted at `HeldStateMirrorQueueManagement`'s
    own entry (`ad4689d`, `74c911f`, `16d3544`)
- `template.yaml` and `scripts/deploy.sh` on this branch
  (`p2-n016-deploy-prerequisites`, based on `p2-n015-alias-aware-lease-table`),
  read resource by resource.
- Read again 2026-12-08 (node P2-N290, the owner's custom domain):
  - AWS Service Authorization Reference, AWS Certificate Manager —
    <https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscertificatemanager.html>
    (`RequestCertificate`'s own lack of a resource type; its
    `ValidationMethod` and `DomainNames` condition keys)
  - AWS Service Authorization Reference, Amazon Route 53 —
    <https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonroute53.html>
    (each action's required resource type; `GetChange`'s own `change`
    type)
  - Route 53 Developer Guide, "Specifying conditions in a policy" —
    <https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/specifying-conditions-route53.html>
    (the three `ChangeResourceRecordSets`-only condition keys, their
    `ForAllValues:` operator, and the lowercase/uppercase value rules)
  - CloudFormation Template Reference, `AWS::CertificateManager::Certificate`
    and `AWS::ApiGatewayV2::DomainName` (the automatic DNS validation
    this template relies on, and the alias-target properties)

## The policy

Apply this as the deploy role's own permissions policy (not its trust
policy — see the separate section below). Replace `<ACCOUNT_ID>` and
`<REGION>` with real values; do not commit the filled-in version to
any git history (S-001). One exception to that placeholder rule:
`CloudFormationSamTransform`'s `Resource` keeps a literal `aws` in the
account position and a literal `*` in the region position — see that
statement's own entry below for why neither is a placeholder to fill
in.

<!-- ops/iam/deploy-role.policy.json begin -->

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CloudFormationServiceStack",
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
      "Resource": "arn:aws:cloudformation:<REGION>:<ACCOUNT_ID>:stack/project-orchestrator-service/*"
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
        "cloudformation:ExecuteChangeSet",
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
      "Resource": "arn:aws:s3:::project-orchestrator-service-planstatebucket-*"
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
      "Resource": "arn:aws:lambda:<REGION>:<ACCOUNT_ID>:function:project-orchestrator-service-*"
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
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-*"
    },
    {
      "Sid": "IamAttachOnlyTheLambdaBasicExecutionManagedPolicy",
      "Effect": "Allow",
      "Action": [
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:ListAttachedRolePolicies"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-*",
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
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-*",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "lambda.amazonaws.com"
        }
      }
    },
    {
      "Sid": "DynamoDbLeaseTables",
      "Effect": "Allow",
      "Action": [
        "dynamodb:CreateTable",
        "dynamodb:DescribeTable",
        "dynamodb:UpdateTable",
        "dynamodb:DeleteTable",
        "dynamodb:UpdateTimeToLive",
        "dynamodb:DescribeTimeToLive",
        "dynamodb:TagResource",
        "dynamodb:UntagResource",
        "dynamodb:ListTagsOfResource"
      ],
      "Resource": "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/project-orchestrator-service-*"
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
      "Resource": "arn:aws:dynamodb:<REGION>:<ACCOUNT_ID>:table/project-orchestrator-service-*"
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
      "Resource": "arn:aws:sqs:<REGION>:<ACCOUNT_ID>:project-orchestrator-service-HeldStateMirror*"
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
          "lambda:FunctionArn": "arn:aws:lambda:<REGION>:<ACCOUNT_ID>:function:project-orchestrator-service-*:live"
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
        "apigateway:DELETE"
      ],
      "Resource": "*"
    },
    {
      "Sid": "SecretsForDeployTimeResolutionAndSmokeToken",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service/mcp-auth-token-*",
        "arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service/github-app-private-key-*",
        "arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service/view-token-*"
      ]
    },
    {
      "Sid": "AcmCertificateRequestForTheOneDomain",
      "Effect": "Allow",
      "Action": "acm:RequestCertificate",
      "Resource": "*",
      "Condition": {
        "StringEquals": { "acm:ValidationMethod": "DNS" },
        "ForAllValues:StringEquals": {
          "acm:DomainNames": ["orchestrator.collab-build.net"]
        }
      }
    },
    {
      "Sid": "AcmCertificateLifecycle",
      "Effect": "Allow",
      "Action": [
        "acm:DescribeCertificate",
        "acm:DeleteCertificate",
        "acm:AddTagsToCertificate",
        "acm:ListTagsForCertificate"
      ],
      "Resource": "arn:aws:acm:<REGION>:<ACCOUNT_ID>:certificate/*"
    },
    {
      "Sid": "Route53ChangeRecordsInTheOneHostedZone",
      "Effect": "Allow",
      "Action": "route53:ChangeResourceRecordSets",
      "Resource": "arn:aws:route53:::hostedzone/REPLACE-WITH-THE-OWNERS-HOSTED-ZONE-ID",
      "Condition": {
        "ForAllValues:StringLike": {
          "route53:ChangeResourceRecordSetsNormalizedRecordNames": [
            "orchestrator.collab-build.net",
            "_*.orchestrator.collab-build.net"
          ]
        },
        "ForAllValues:StringEquals": {
          "route53:ChangeResourceRecordSetsRecordTypes": ["A", "CNAME"]
        }
      }
    },
    {
      "Sid": "Route53ReadsForTheCustomDomain",
      "Effect": "Allow",
      "Action": [
        "route53:ListResourceRecordSets",
        "route53:GetHostedZone",
        "route53:GetChange"
      ],
      "Resource": [
        "arn:aws:route53:::hostedzone/REPLACE-WITH-THE-OWNERS-HOSTED-ZONE-ID",
        "arn:aws:route53:::change/*"
      ]
    }
  ]
}
```

<!-- ops/iam/deploy-role.policy.json end -->

## Statement by statement, and what it derives from

### `CloudFormationServiceStack` — the stack `scripts/deploy.sh` deploys

Every `cloudformation:*` action `sam deploy` needs to create,
changeset-update, and describe `template.yaml`'s own stack
(`STACK_NAME`, default `project-orchestrator-service`). Each action's
required resource type, per the Service Authorization Reference, is
`stack*` (the asterisk means the SDK requires you to name it) —
`CreateStack`, `UpdateStack`, `DeleteStack`, `CreateChangeSet`,
`DescribeChangeSet`, `ExecuteChangeSet`, `DeleteChangeSet`,
`DescribeStackEvents`, `DescribeStackResource(s)`, `GetTemplate`,
`ListStackResources`, and `ListChangeSets` all require it; only
`DescribeStacks` and `GetTemplateSummary` list it as optional.
`DeleteStack` is included because CloudFormation performs an
automatic rollback-to-nothing on a first-ever `CreateStack` that
fails, using the calling principal's own credentials (`deploy.sh`
passes no `--role-arn`), which is a real `DeleteStack` call this role
must be able to make. `cloudformation:ValidateTemplate` is
deliberately absent: `sam validate --lint` runs `cfn-lint` locally and
makes no AWS API call (confirmed by
`.github/workflows/checks.yml`'s `sam-validate-lint` job on branch
`p2-n014-pr-checks`, which requests no OIDC token and configures no
AWS credentials at all), so nothing in this project's pipeline ever
calls the AWS-side `ValidateTemplate` action.

### `CloudFormationSamManagedArtifactStack` — confirming `--resolve-s3`

`--resolve-s3` is documented to "Automatically create an Amazon S3
bucket to use for packaging and deploying" (`sam deploy` CLI
reference). The walkthrough in "Intro to `sam deploy`" shows exactly
what it creates and how it is named:

> `Managed S3 bucket: aws-sam-cli-managed-default-samclisam-s3-demo-bucket-1a4x26zbcdkqr`
> `A different default S3 bucket can be set in samconfig.toml and auto resolution of buckets turned off by setting resolve_s3=False`

That bucket is not simply provisioned by a bare API call: the SAM CLI
troubleshooting page's own error text — `Error: Failed to create
managed resources: Unable to locate credentials` — names this step
"creat[ing] managed resources" and states it fails without AWS
credentials, i.e. it is a real, credentialed creation step, not a
passive lookup. `sam delete`'s reference page independently documents
the same "auto-provisioned alongside your stack, needs its own
deletion" shape for the ECR case, calling it a "companion stack" (its
own separate CloudFormation stack, checked and offered for deletion
separately from the main one). The naming convention
`aws-sam-cli-managed-default-<suffix>` for the bucket is consistent
with a CloudFormation-managed stack named `aws-sam-cli-managed-default`
whose stack output is that bucket name — the same
`<StackName>-<LogicalId>-<random>` pattern CloudFormation's own
"resource custom naming" page gives as its worked example (see the
naming caveat below). I could not find a page in the developer guide
that states in so many words "this is a second CloudFormation stack",
so this statement's existence rests on that chain of inference rather
than one sentence I can quote — flagged here rather than asserted as
directly quoted. The action list mirrors `CloudFormationServiceStack`
exactly because AWS does not publish the SAM CLI's internal call
sequence for this stack; granting parity is the honest choice over
guessing a narrower subset.

### `CloudFormationSamTransform` — a gap this document had, found in production

> **Added 2026-09-06 (node P2-N016, task T035, K-011).** This policy
> did not grant `cloudformation:CreateChangeSet` on the
> `Serverless-2016-10-31` transform until the first real CI deploy
> ran and failed with:
>
> ```
> User: arn:aws:sts::<ACCOUNT_ID>:assumed-role/project-orchestrator-service-deploy/GitHubActions
> is not authorized to perform: cloudformation:CreateChangeSet on resource:
> arn:aws:cloudformation:<REGION>:aws:transform/Serverless-2016-10-31
> because no identity-based policy allows the cloudformation:CreateChangeSet action
> ```
>
> This document previously presented itself as a complete derivation
> ("derived from reading \[`scripts/deploy.sh` and `template.yaml`\],
> resource by resource" — see the top of this file); it was not, and a
> reader who applied the earlier version needs to know precisely what
> was missing and why, not just that it is now fixed.
>
> The cause is distinct from every other gap this document already
> flags (`SamManagedArtifactBucket`'s unverified action list, the
> naming caveat's "might" hedge, `SecretsForDeployTimeResolutionAndSmokeToken`'s
> widening beyond O7's literal text) — each of those considered a real
> resource and reasoned about incomplete AWS documentation for it. The
> transform was never considered at all, because "resource by
> resource" means resource by `Resources:` block entry, and the
> transform is not one: `template.yaml` names it exactly once, in
> `Transform: AWS::Serverless-2016-10-31` on line 2, above
> `Resources:` entirely. That line does not declare a resource — it
> tells CloudFormation which macro to run _against_ the template
> before any resource in it is created, and CloudFormation apparently
> treats running that macro as an action requiring authorization on
> the macro itself, as a resource of its own, separately from every
> resource the macro's output declares. A derivation walking the
> `Resources:` block, however carefully, has no line to visit for
> that.
>
> CloudFormation's own macros documentation confirms the transform is
> a thing CloudFormation itself hosts and mediates: "the
> `AWS::Include` and `AWS::Serverless` transforms, which are macros
> hosted by CloudFormation"
> (<https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/template-macros.html>,
> read 2026-09-06). But that sentence does not itself state the
> permission requirement — it is offered here as context, not as the
> source of the grant. I checked for the requirement itself in the two
> places this document already cites for exactly this kind of
> question and found it in neither: the AWS Service Authorization
> Reference's own actions table for `cloudformation:CreateChangeSet`
> (already cited above) lists only `stack*` as its resource type, no
> `transform`; and `transform` does not appear anywhere in that
> service's "Resource types defined by AWS CloudFormation" table at
> all, nor anywhere on the SAM developer guide's permissions page
> (also already cited above). The requirement is real — the error text
> above names the exact action and the exact resource ARN CloudFormation
> checked it against — but nothing in AWS's own reference documentation
> states it in advance. This statement is added on that runtime
> evidence, flagged honestly as such, not presented as sourced the way
> the rest of this policy is.
>
> The `Resource` value is also the one place in this file that
> deliberately breaks the `<ACCOUNT_ID>`/`<REGION>` placeholder
> convention used everywhere else, and both departures are
> load-bearing, not typos to "fix":
>
> - **`aws` in the account position** is CloudFormation's own literal
>   for a resource AWS owns rather than the caller's account — the
>   transform is AWS's, not this deploy role's account's, so there is
>   no account ID to substitute here.
> - **`*` in the region position** is the region wildcard the owner
>   applied deliberately when fixing this in the live policy: the
>   transform ARN is regional (the error above shows it literally,
>   `arn:aws:cloudformation:<REGION>:aws:transform/...`), and pinning
>   it to this stack's current `<REGION>` would only reproduce this
>   exact outage the next time this stack, or any future one, deploys
>   to a different region.

### `CloudFormationTemplateSummaryBeforeAnyStackExists` and `ApiGatewayV2AuthoringHasNoResourceLevelPermissions` — the two genuine `Resource: "*"` cases

- **`cloudformation:GetTemplateSummary`** — the Service Authorization
  Reference lists its resource type as `stack` **without** the
  asterisk that marks a required scope, and its own description reads
  "Grants permission to return information about a **new or
  existing** template" (emphasis mine) — it is the action SAM CLI
  uses to inspect a template file that may not yet correspond to any
  stack (the first-ever deploy). There is no stack ARN to scope to
  before the stack exists, so `Resource: "*"` is the documented,
  correct shape here, not a shortcut.
- **`apigateway:POST` / `GET` / `PATCH` / `DELETE`** — every
  `AWS::ApiGatewayV2::*` authoring operation (`CreateApi`, `GetApi`,
  `UpdateApi`, `DeleteApi`, `CreateIntegration`, `GetIntegration`,
  `UpdateIntegration`, `DeleteIntegration`, `CreateRoute`, `GetRoute`,
  `UpdateRoute`, `DeleteRoute`, plus the implicit `$default` stage
  SAM's `AWS::Serverless::HttpApi` creates) maps to one of these four
  IAM actions in the Service Authorization Reference's actions table.
  I checked that reference's own "Resource types defined by Amazon
  API Gateway Management V2" section directly: it is **empty** — this
  service defines no ARN-format resource type for these actions at
  all. There is nothing to scope to; `Resource: "*"` is the only
  legal shape the documentation supports for authoring an HTTP API,
  its integration, and its routes. (API Gateway does define a
  resource type for _invoking_ a deployed API,
  `execute-api:Invoke` — irrelevant here, since this role never
  invokes the API.)

### `SamManagedArtifactBucket`

Scoped to the two ARN forms (bucket and bucket contents) of the one
bucket name prefix `aws-sam-cli-managed-default-*` established above.
The action list is broader than "just upload the template and code" —
`PutBucketPolicy`, `PutEncryptionConfiguration`, and
`PutBucketPublicAccessBlock` are included because a bucket AWS
provisions for you on your behalf is a reasonable candidate for
security-hardening properties (SSL-only bucket policy, default
encryption, public-access block) that a "managed resources" step
would set, but I could not find the managed stack's own template
published anywhere in the developer guide to confirm which of these
it actually sets. This is the one statement in this policy where I
chose a defensibly-scoped-but-unverified action list over a documented
one, flagged honestly rather than presented as sourced.

> **Noted 2026-12-05 (rework after task T850).** Applying this
> statement, IAM's policy validator warned that the second `Resource`
> entry, `arn:aws:s3:::aws-sam-cli-managed-default-*/*`, is already
> matched by the first, `arn:aws:s3:::aws-sam-cli-managed-default-*` —
> a warning, not a refusal, and the owner left both entries as written
> rather than dropping the second. The warning is correct, and specific
> to this statement's wildcard position: the usual bucket-plus-object
> ARN pair (the same shape `PlanStateBucketManagement`'s own entry
> above would use if it needed object-level actions) has no wildcard in
> the bucket-ARN form, so that form matches only the bucket itself and
> the `/*` form is doing real, separate work. Here the wildcard sits
> inside the bucket _name_, and IAM matches `*` against any character
> including `/`, so `aws-sam-cli-managed-default-*` already matches
> `aws-sam-cli-managed-default-anything/anything-after-a-slash` too —
> the second entry adds no grant the first does not already give. Nothing
> breaks by keeping it: IAM evaluates each `Resource` entry
> independently, and a wholly subsumed entry is inert, not conflicting.
> Both entries stay because this is the bucket-plus-object-contents
> pair every other bucket statement in this policy and the preview
> document's own copy of it uses, and narrowing it to one entry here
> alone would make this the one exception without changing what the
> role can do.

### `PlanStateBucketManagement` — a gap this document had, found in production (node P2-N188)

> **Added 2026-12-03 (node P2-N188).** This policy granted no action at
> all on the bucket `template.yaml`'s own stack creates
> (`PlanStateBucket`, an `AWS::S3::Bucket`, added by node P2-N135)
> until the first deploy of its merge commit failed. Merge commit
> `5448428` (pull request #129) deployed as run `47214781659`, which
> failed:
>
> ```
> CREATE_FAILED AWS::S3::Bucket PlanStateBucket Resource handler returned message:
> "User: arn:aws:sts::<ACCOUNT_ID>:assumed-role/project-orchestrator-service-deploy/GitHubActions
> is not authorized to perform: s3:CreateBucket on resource:
> "arn:aws:s3:::project-orchestrator-service-planstatebucket-vswnwrezrhon" because
> no identity-based policy allows the s3:CreateBucket action
> (Service: S3, Status Code: 403, Request ID: VEYB585VYFPB1NA4, ...)
> ```
>
> (the account ID in the quoted log is replaced here with this
> document's usual placeholder — S-001; the log itself carries the
> real number). The stack rolled back and production kept serving the
> previous commit, `f7fe2da`.
>
> `template.yaml`'s `PlanStateBucket` declares three properties beyond
> its bare type: `BucketEncryption`, `PublicAccessBlockConfiguration`,
> and `Tags`. Each maps to one `s3:Put*`/`s3:Get*` pair in the AWS
> Service Authorization Reference's S3 actions table —
> `PutEncryptionConfiguration`/`GetEncryptionConfiguration`,
> `PutBucketPublicAccessBlock`/`GetBucketPublicAccessBlock`,
> `PutBucketTagging`/`GetBucketTagging` — the same Get-alongside-Put
> pairing `SamManagedArtifactBucket` above already uses for its own
> encryption, public-access-block and tagging actions, read from the
> same table, not reinvented here. `s3:CreateBucket` and
> `s3:DeleteBucket` are the resource's own lifecycle actions (create,
> and delete on a stack deletion or a replacement update);
> `CreateBucket` is the exact action the failed run's own event names,
> quoted above. Node P2-N137 ("the held state and its mirror", sharing
> this same bucket, P2-N025's next child) will add a
> `LifecycleConfiguration` property to this resource — its own note
> reads "a lifecycle rule expires per-version state objects after 30
> days" — so this statement also grants
> `s3:PutLifecycleConfiguration`/`s3:GetLifecycleConfiguration` now,
> rather than leaving a second gap for that node to find in production
> the way this one was found.
>
> All ten actions' own entries in the AWS Service Authorization
> Reference, including its programmatic form
> (`servicereference.us-east-1.amazonaws.com/v1/s3/s3.json`, read
> 2026-12-03), list exactly one resource type each, `bucket` — no
> object-level ARN is needed for any of them, so this statement's
> `Resource` carries only the bucket ARN form, unlike
> `SamManagedArtifactBucket`'s bucket-plus-contents pair. Unlike that
> statement, there was no single AWS-published permissions list to
> quote for this resource type: the CloudFormation User Guide's own
> `AWS::S3::Bucket` page carries no "required IAM permissions" section
> (checked directly, 2026-12-03). This statement's action list is
> derived from the property mapping above plus the Service
> Authorization Reference's action/resource-type table, not quoted
> from one authoritative permissions table the way
> `CloudFormationSamTransform`'s error text, or this entry's own
> `CreateBucket`, could be.

### `LambdaFunctionAliasesAndFunctionUrls`

Every `lambda:*` action here has resource type `function*` (required)
in the Service Authorization Reference — this covers the function
itself, both aliases (`LiveAlias`, `PreprodAlias` — Lambda scopes
alias operations under the parent function's ARN, not a separate
alias ARN type), the Function URL, and the two
`AWS::Lambda::Permission` grants (`AddPermission` / `RemovePermission`,
whose resource-based-policy target is the function). This statement
is also where **O7's promote-and-smoke grant lives**: `PublishVersion`,
`UpdateAlias`, and `GetAlias` are already present for `sam deploy`'s
own needs (`deploy.sh`'s `LiveVersion` read-back calls `get-alias`
directly) and are exactly the three actions child D's promote step
needs — no separate statement was required.

### `IamExecutionRoleManagement`, `IamAttachOnlyTheLambdaBasicExecutionManagedPolicy`, `IamPassRoleToLambdaOnly` — `CAPABILITY_IAM`

`template.yaml` gives `McpFunction` no `Role:` property, so SAM
generates the function's execution role implicitly from its
`Policies:` list (two `DynamoDBCrudPolicy` grants) — this is exactly
what `--capabilities CAPABILITY_IAM` acknowledges, and it is why the
deploy role needs IAM permissions at all. Every `iam:*` action here
has resource type `role*` (required) in the Service Authorization
Reference. Two things are scoped beyond the bare role ARN:

- **`AttachRolePolicy` / `DetachRolePolicy`** carry an `ArnEquals`
  condition on `iam:PolicyARN`, restricting them to the one AWS
  managed policy this function's implicit role ever needs
  (`AWSLambdaBasicExecutionRole` — CloudWatch Logs only). This role
  cannot attach any other managed policy to anything, including
  itself.
- **`PassRole`** carries `iam:PassedToService: lambda.amazonaws.com`
  — this role can pass the execution role it creates to Lambda and to
  nothing else, regardless of what other role names might ever match
  the resource pattern below.

### The naming caveat that applies to `LambdaFunctionAliasesAndFunctionUrls`, the three IAM statements, `DynamoDbLeaseTables`, `PlanStateBucketManagement`, and `HeldStateTableManagement`

`template.yaml` sets no `FunctionName`, no `RoleName` (there is no
explicit `AWS::IAM::Role` resource at all — SAM generates one), and
no `TableName` for either DynamoDB table. Each property's own
CloudFormation documentation says the same thing: _"If you don't
specify a name, CloudFormation generates \[a unique physical ID /
one]"_ — and does not commit to an exact format. CloudFormation's
"resource custom naming" page is the closest thing to a documented
format, and it is a worked example, not a guarantee: _"CloudFormation
might name an Amazon S3 bucket with the following physical ID
`MyStack-MyBucket-abcdefghijk1`"_ (emphasis on "might"). Given that
hedge, I scoped these four statements to the prefix
`project-orchestrator-service-*` — the stack name `deploy.sh` uses by
default (`STACK_NAME`) — rather than to `Resource: "*"`, because a
stack-name prefix is real, documented, and meaningfully narrower than
the account, but I am stating plainly that **this is my inference
from a "might," not a citation of a contract**, and it depends on
`STACK_NAME` keeping its default value. Two consequences follow: if
the owner ever runs `deploy.sh` with a non-default `STACK_NAME`, this
policy needs updating first; and the durable fix is to give
`McpFunction`, `LeaseTable`, and `PreprodLeaseTable` explicit names in
`template.yaml` (which would also let this policy scope to exact ARNs
instead of a prefix) — that is a `template.yaml` change, outside what
I may edit this session, so it is a Backlog item rather than something
I did.

### `DynamoDbLeaseTables`

Every action has resource type `table*` (required). Both
`LeaseTable` and `PreprodLeaseTable` fall under the same prefix
wildcard for the reason above.

`PlanStateBucketManagement` falls under the same caveat, but with no
"might" to hedge: `template.yaml` sets no `BucketName` for
`PlanStateBucket` either, so CloudFormation generates its physical ID
the same documented-as-a-worked-example way — but this one is
confirmed, not inferred, because the failed run quoted above names it
directly: `project-orchestrator-service-planstatebucket-vswnwrezrhon`,
exactly the `<STACK_NAME>-<lowercased logical ID>-<random>` shape,
with only the random suffix varying between attempts. The statement's
`Resource` is scoped to the confirmed prefix,
`project-orchestrator-service-planstatebucket-*`.

### `HeldStateTableManagement` — added beside the legacy statement, not folded into it (node P2-N222)

> **Added 2026-12-05 (node P2-N222).** `HeldStateTable` (node P2-N190)
> declares `BillingMode`, `AttributeDefinitions`, `KeySchema`, and
> `Tags` — no `TimeToLiveSpecification`, so neither of
> `DynamoDbLeaseTables`' two TTL actions is needed here. Every other
> action that statement grants (`CreateTable`, `DescribeTable`,
> `UpdateTable`, `DeleteTable`, `TagResource`, `UntagResource`,
> `ListTagsOfResource`) maps the same way that statement's own entry
> above already derives them, for the same reason: each has resource
> type `table*` (required) in the Service Authorization Reference, and
> a `Tags` property maps to the `TagResource` / `UntagResource` /
> `ListTagsOfResource` triple.
>
> This is a new, separate statement, not a widened `DynamoDbLeaseTables`,
> for the reason the amendment at the top of this document gives: that
> statement "may be removed from the role" once the stack update that
> deletes `LeaseTable` and `PreprodLeaseTable` succeeds. Its `Resource`
> pattern (`project-orchestrator-service-*`) already happens to match
> `HeldStateTable`'s probable generated name too — but relying on that
> coincidence would silently remove `HeldStateTable`'s own permissions
> the day the legacy statement is deleted, reproducing the same gap
> this node exists to close. `HeldStateTableManagement` exists so that
> removal stays safe.
>
> The naming caveat above applies here exactly as it does to
> `DynamoDbLeaseTables`: `template.yaml` sets no `TableName`, so this
> statement's `Resource` is the same unconfirmed, broad
> `project-orchestrator-service-*` stack-name prefix — unlike
> `HeldStateMirrorQueueManagement` below, no failed run's own event
> names `HeldStateTable`'s generated physical ID to confirm a tighter
> one (the table and bucket steps were "cancelled" by the rollback the
> queue's `CreateQueue` denial caused, never independently refused —
> see that statement's own entry for the quoted error).

### `HeldStateMirrorQueueManagement` — the confirmed, proven gap (node P2-N222)

> **Added 2026-12-05 (node P2-N222).** Every production deploy since
> node P2-N190 merged (`majodali/project-orchestrator-service#143`,
> 2026-12-04T23:38Z) has rolled back on the same denial, confirmed by
> three runs (`ad4689d`, `74c911f`, `16d3544`):
>
> ```
> is not authorized to perform: sqs:createqueue on resource:
> arn:aws:sqs:us-west-2:<ACCOUNT_ID>:project-orchestrator-service-HeldStateMirrorDeadLetterQueue-...fifo
> ```
>
> (the lowercase `sqs:createqueue` is the CloudTrail event's own
> casing; the IAM action is `sqs:CreateQueue`). That log confirms both
> the one action known missing and the generated name's prefix,
> `project-orchestrator-service-HeldStateMirrorDeadLetterQueue-` —
> and, since `HeldStateMirrorQueue`'s own logical ID begins the same
> way, `Resource` below is scoped to the shared, confirmed prefix
> `project-orchestrator-service-HeldStateMirror*` rather than the whole
> stack, the same choice `PlanStateBucketManagement` above makes once a
> real failure confirms a resource's generated name, covering both
> queues with one statement.
>
> `HeldStateMirrorDeadLetterQueue` and `HeldStateMirrorQueue` declare
> only `FifoQueue`, `Tags` (the dead-letter queue), and additionally
> `ContentBasedDeduplication`, `VisibilityTimeout`, `RedrivePolicy` (the
> main queue) — no property beyond what `CreateQueue` and
> `SetQueueAttributes` already cover between them; `RedrivePolicy` and
> `VisibilityTimeout` are queue attributes, set through
> `SetQueueAttributes` the same way `ContentBasedDeduplication` and the
> FIFO suffix are, not through a separate action. Per the AWS Service
> Authorization Reference's own Amazon SQS actions table (read again
> 2026-12-05,
> <https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonsqs.html>),
> every one of this statement's eight actions has resource type
> `queue*` — required, no exception — including `CreateQueue` itself
> (unlike Lambda's own `CreateEventSourceMapping` below, SQS requires a
> queue ARN even to create one, the same way S3's `CreateBucket` and
> DynamoDB's `CreateTable` do above). `TagQueue` is included alongside
> `CreateQueue` because that reference's own "API operations" table
> maps the `CreateQueue` operation to both `sqs:CreateQueue` and
> `sqs:TagQueue` — the operation applies a queue's `Tags` property by
> calling both, the way `SetQueueAttributes` alone would not.
>
> **Reconciling the owner's own first-draft fix.** The owner already
> applied, outside this document, a statement with exactly this action
> list — `CreateQueue`, `DeleteQueue`, `GetQueueAttributes`,
> `SetQueueAttributes`, `GetQueueUrl`, `TagQueue`, `UntagQueue`,
> `ListQueueTags` — which this derivation independently confirms: no
> action differs. What differs is `Resource`: the applied draft scoped
> it to the whole stack prefix, `project-orchestrator-service-*`,
> rather than the confirmed, narrower
> `project-orchestrator-service-HeldStateMirror*` above. Both are wide
> enough for the deploy to succeed; this document gives the narrower
> one as the target, on this document's own stated preference for the
> tightest prefix a real failure confirms (`PlanStateBucketManagement`'s
> own entry above), and names the difference here rather than silently
> presenting a target the owner's live role may not yet match.
> Narrowing it is an owner action, asked at this node's close; nothing
> fails if it is left at the wider scope already applied.

### `HeldStateMirrorEventSourceMappingManagement` — scoped by condition, not by resource (node P2-N222)

> **Added 2026-12-05 (node P2-N222).** `HeldStateMirrorEventSourceMapping`
> is an `AWS::Lambda::EventSourceMapping`, a resource type no other
> statement in this policy already reaches. Its physical ID is an
> AWS-generated UUID, never a name `STACK_NAME` or a logical ID
> predicts (`arn:aws:lambda:<REGION>:<ACCOUNT_ID>:event-source-mapping:${UUID}`,
> the AWS Service Authorization Reference's own "Resource types defined
> by AWS Lambda" table, read 2026-12-05,
> <https://docs.aws.amazon.com/service-authorization/latest/reference/list_awslambda.html>) —
> there is no prefix to scope to the way every other statement in this
> policy manages, including the two added above.
>
> That same reference lists `CreateEventSourceMapping` with no resource
> type at all (`Resource: "*"` is the only legal shape, the same
> reasoning `CloudFormationTemplateSummaryBeforeAnyStackExists` and
> `ApiGatewayV2AuthoringHasNoResourceLevelPermissions` already give for
> their own `"*"` grants), while `GetEventSourceMapping`,
> `UpdateEventSourceMapping`, and `DeleteEventSourceMapping` each
> require the `eventSourceMapping*` resource type but accept a `"*"`
> ARN under a condition instead, since there is no prefix to narrow it
> with. All four actions this statement grants list
> `lambda:FunctionArn` among their own condition keys in that reference
> (checked for each action individually, not assumed from the others).
> `template.yaml` sets `FunctionName: !Ref LiveAlias` on this resource,
> so `Condition` below restricts every one of these four actions to
> event source mappings on that one qualified function ARN — the same
> `project-orchestrator-service-*` naming-caveat prefix the function's
> own name already carries elsewhere in this document, qualified
> `:live` — rather than leaving them at a bare, unscoped `Resource: "*"`
> the way the two genuinely unscopable actions elsewhere in this policy
> are.
>
> **Corrected 2026-12-05 (rework after task T850).** This document
> originally gave the condition as `StringLike`, reasoned (wrongly) from
> the function-name segment being a wildcard rather than a literal. IAM
> requires `ArnLike` here, not `StringLike`: the AWS Service
> Authorization Reference's own condition-keys table for AWS Lambda
> (read again 2026-12-05) lists `lambda:FunctionArn`'s **Type** as `ARN`,
> not `String` — an ARN-typed condition key takes the `Arn*` family of
> operators (`ArnEquals`, `ArnLike`, and their `Not` forms), the same
> way a plain string-typed key takes `String*`. `ArnLike`, not
> `ArnEquals`, because the function-name segment is a wildcard, not a
> literal (`IamAttachOnlyTheLambdaBasicExecutionManagedPolicy`'s own
> `ArnEquals` above is a literal comparison for exactly this reason: no
> wildcard belongs in an equality operator). The owner's words: "Use
> \"ArnLike\" operator rather than \"StringLike\" operator." `ListEventSourceMappings` is left
> out: nothing in `scripts/deploy.sh` or a `sam deploy` run against one
> known resource ever needs to enumerate every mapping in the account,
> the same reason `DynamoDbLeaseTables` above grants no `ListTables`.
>
> **What this session could not confirm.** This node's own note records
> that a Lambda event-source-mapping statement was already applied
> live, alongside the SQS fix, but not its exact action list or
> resource shape — unlike the SQS statement above, there is nothing to
> reconcile this derivation against word for word. This statement is
> offered as this document's own independently-derived target; if the
> owner's applied one differs, the difference is for the owner to find
> by comparing the two, the same way the OIDC trust-policy section below
> already asks for a comparison this session cannot make itself (no
> session dispatched to build this holds AWS credentials).

### `SecretsForDeployTimeResolutionAndSmokeToken` — wider than O7's one-line summary, and why

The plan's O7 text names one grant: `secretsmanager:GetSecretValue`
"on that one secret" (the bearer token). Reading `template.yaml`
found two `{{resolve:secretsmanager:...}}` dynamic references, not
one — `MCP_AUTH_TOKEN` (from `AuthTokenSecretName`) **and**
`GITHUB_APP_PRIVATE_KEY` (from `GithubAppPrivateKeySecretName`).
`docs/runbook.md`'s own troubleshooting section already documents
that CloudFormation resolves a dynamic secret reference "using the
deploying principal's permissions, not the Lambda's execution role" —
so the deploy role needs `secretsmanager:GetSecretValue` on **both**
secrets for `sam deploy` itself to succeed, not just the one the
smoke test separately reads at promote time. I have included both;
this is a widening of O7's literal text grounded in `template.yaml`
and `docs/runbook.md`, not a new invention, and I am flagging it
rather than treating it as self-evidently already covered. Both
secret names are exact strings from `docs/runbook.md` Steps 1 and 2
(`project-orchestrator-service/mcp-auth-token`,
`project-orchestrator-service/github-app-private-key`); the trailing
`-*` accounts for the random suffix Secrets Manager appends to every
secret's ARN.

**Added by node P2-N021 (the web view's first version, owner action
O-view-2).** `template.yaml` gained a third dynamic reference,
`VIEW_TOKEN` (from `ViewTokenSecretName`), and `scripts/smoke-test.sh`
gained a fourth check that reads the same secret at run time. So the
statement gains a third resource,
`project-orchestrator-service/view-token-*`. The name is the one
`docs/runbook.md`'s "The web view" section creates under O-view-1. The
wildcard also covers the dated names that section's rotation
procedure creates (`project-orchestrator-service/view-token-2026-11`
and so on). No other statement changes: the view adds route keys to
the existing HTTP API, which `ApiGatewayV2AuthoringHasNoResourceLevelPermissions`
already covers, and no new resource type.

### `AcmCertificateRequestForTheOneDomain`, `AcmCertificateLifecycle`, `Route53ChangeRecordsInTheOneHostedZone`, `Route53ReadsForTheCustomDomain` — the owner's custom domain (node P2-N290)

Four statements, not two, because a statement carries one `Resource`
element and the plan's two grants ("ACM" and "Route 53") each cover
actions that do not share one resource shape. Per the AWS Service
Authorization Reference (read 2026-12-08):

- **`acm:RequestCertificate`**
  (<https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscertificatemanager.html>)
  has **no resource type at all** — `Resource` must be `"*"`, not
  something this statement may narrow. It supports the
  `acm:ValidationMethod` (String) and `acm:DomainNames`
  (ArrayOfString) condition keys, which this statement uses to pin the
  call to a DNS-validated request for exactly
  `orchestrator.collab-build.net`.
- **`acm:DescribeCertificate`, `DeleteCertificate`,
  `AddTagsToCertificate`, `ListTagsForCertificate`** each require the
  `certificate` resource type
  (`arn:aws:acm:${Region}:${Account}:certificate/${CertificateId}`) —
  a separate statement from the request above because the certificate
  id does not exist before the request succeeds.
- **`route53:ChangeResourceRecordSetsNormalizedRecordNames`,
  `...RecordTypes`, and `...Actions`** are multi-valued condition keys
  belonging to `route53:ChangeResourceRecordSets` alone (Route 53's
  "Specifying conditions in a policy" page,
  <https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/specifying-conditions-route53.html>,
  and the Amazon Route 53 actions table,
  <https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonroute53.html>,
  both read 2026-12-08), so each takes a `ForAllValues:` operator — a
  record name must be lowercase with no trailing dot, a type and an
  action must be uppercase. `route53:ChangeResourceRecordSetsActions`
  is deliberately left off this statement: which of `CREATE`,
  `UPSERT`, and `DELETE` CloudFormation actually issues for the
  certificate's DNS-validation record has not been read anywhere this
  session could check, and a guessed condition would fail the deploy
  rather than contain one — a tightening for later, once that read is
  done.
- **`route53:ChangeResourceRecordSets`, `ListResourceRecordSets`, and
  `GetHostedZone`** each require the `hostedzone` resource type;
  **`route53:GetChange`** requires `change` instead (the only resource
  type it takes), so it shares a statement with the two reads above it
  rather than with the change action, which cannot take that resource
  type. No API Gateway statement is added for the domain name or the
  mapping: `ApiGatewayV2AuthoringHasNoResourceLevelPermissions` above
  already allows `apigateway:POST|GET|PATCH|DELETE` on `"*"`, which
  covers `AWS::ApiGatewayV2::DomainName` and `::ApiMapping` the same
  way it already covers every other `AWS::ApiGatewayV2::*` resource in
  this policy; `apigateway:PUT`, which this production role does not
  hold, is needed for neither.

**What this session could not fill in.** `Route53ChangeRecordsInTheOneHostedZone`'s
and `Route53ReadsForTheCustomDomain`'s `Resource` ARNs carry the
literal
`REPLACE-WITH-THE-OWNERS-HOSTED-ZONE-ID` where the real Route 53
hosted zone id for `orchestrator.collab-build.net` belongs. The
owner's note for this node says only that the zone exists in their
Route 53 and is registered; no plan, specification, or node note this
session could read ever states the zone's id, and no session
dispatched to build this holds AWS credentials to look it up (the same
limit the OIDC trust-policy section below states for the trust
policy). This is **not** one of `ops-apply.sh`'s `<REGION>` /
`<ACCOUNT_ID>` placeholders — D714 puts this domain's own literals
directly in the file, not behind a third `render()` substitution — so
the placeholder above must be replaced by hand, in this file and in
`ops/iam/operations-boundary.policy.json`'s matching copy, before
either is applied. Left unreplaced, the two Route 53 statements grant
nothing (no hosted zone matches that id), which fails the first domain
deploy closed rather than silently granting the wrong zone's records —
but it does mean this node's pull request cannot go further than this
pending the owner's answer (see this task's `asks`).

### `ReadFireTokens` — not a deploy-role statement, and why this document still names it (node P2-N049, design 6)

P2-N046's fire check needs `secretsmanager:GetSecretValue` on the
fire secrets, but on the **function's execution role**, not this
deploy role: a fire token is read at runtime
(`src/fire/secrets.ts`), never resolved by CloudFormation at deploy
time the way the three secrets above are, so the deploy role itself
never calls `GetSecretValue` on a fire secret. `template.yaml`'s
`McpFunction.Properties.Policies` declares that grant directly, scoped
to the `agent/project-orchestrator*` secret-name prefix
(`docs/runbook.md`, "Adding a scheduled task"; D166, P2-N049 rework).
SAM renders a
`Policies` entry as an inline policy on the generated execution role
(`AWS::IAM::Role.Policies`), which CloudFormation applies with its own
`iam:PutRolePolicy` / `iam:DeleteRolePolicy` calls against that role —
exactly the actions `IamExecutionRoleManagement` above already grants
this deploy role, scoped to the same `project-orchestrator-service-*`
role-name prefix the execution role falls under. **No new statement
is added to this policy for design 6.** This section exists only so a
reader checking "what does the IAM change of design 6 need" finds the
answer recorded here, as P4-N046 recorded a secrets grant before its
owner action, rather than concluding the gap was missed.

## `CAPABILITY_IAM`, summarized

`deploy.sh` passes `--capabilities CAPABILITY_IAM`, not
`CAPABILITY_NAMED_IAM` — correct, because `template.yaml` never sets
an explicit IAM resource name (see the naming caveat above);
`CAPABILITY_NAMED_IAM` is only required when a template names its own
IAM resources. Nothing in this policy needs to change if that stays
true; it would need `CAPABILITY_NAMED_IAM` (and this document's IAM
statements revisited) if a future change gave the execution role an
explicit `RoleName`.

## Does the OIDC trust policy need changing? (the I2 clause)

> **Corrected 2026-09-02 (node P2-N016, task T034, K-011).** This
> section originally reasoned that `majodali/project-orchestrator-service`
> predated GitHub's immutable-subject-claims cutoff (stated here, at
> the time, as 2026-08-27) and so needed only the plain `sub` form
> below. **That reasoning was wrong.** The repository was created
> **2026-08-26**, which is _after_ the cutoff, **2026-07-15**, not
> before it — this repository uses immutable subject claims
> **mandatorily**, not optionally, and the plain form was never a
> correct target for it. The JSON and the sourced reasoning below are
> now the immutable form; nothing else in this document changed. If
> the owner applied the original plain-form JSON at O7, the trust
> policy needs correcting to the form below, or every OIDC assumption
> will keep failing with the bare `sts:AssumeRoleWithWebIdentity`
> denial that names no failing condition —
> `.github/workflows/oidc-preflight.yml` (node P2-N016) exists to
> make that mismatch visible on demand, and
> `.github/workflows/deploy.yml`'s own first step does the same
> automatically on a broken merge.

**This session cannot read the deploy role's actual trust policy** —
no dispatched session holds AWS credentials (see K-011 in the
specification's _How verification runs_ section), which is why I2
marks this clause owner-attested. What follows is the target shape,
for the owner to compare the live policy against and correct if it
differs, per plan decision 3 and specification criterion I2: the
subject must be restricted to this repository's `main` ref, not to
the repository alone and not to any ref.

<!-- ops/iam/deploy-role.trust.json begin -->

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
          "token.actions.githubusercontent.com:sub": "repo:majodali@576567/project-orchestrator-service@1347863895:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

<!-- ops/iam/deploy-role.trust.json end -->

Source: GitHub's "Security hardening your deployments — OIDC in AWS"
guide (<https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws>,
read again 2026-09-02), which gives the `Condition` shape (`aud` +
`token.actions.githubusercontent.com:sub`) and states plainly that IAM
"recommends that users evaluate the [`sub`] condition key... to limit
which GitHub actions are able to assume the role." That page documents
two subject-claim syntaxes and states which repositories use which:
the mutable form, `repo:OWNER/REPO:ref:refs/heads/BRANCH`, for
repositories that predate GitHub's immutable-subject-claims cutoff and
have not opted in; and the **immutable** form, literally
`repo:OWNER@OWNER-ID/REPO@REPO-ID:ref:refs/heads/BRANCH`, for
repositories created after **July 15, 2026** or that have opted in.
`majodali/project-orchestrator-service` was created **2026-08-26** —
after that cutoff — so it uses the immutable form **mandatorily**, not
by opt-in, which is what the JSON above now carries. Owner ID `576567`
and repository ID `1347863895` are confirmed from the GitHub API and
are public identifiers, not secrets (S-001 governs secret _values_,
not these) — written literally here rather than as a placeholder,
because a placeholder would defeat the point of a document the owner
pastes from directly.

If the role's current trust policy already matches the JSON above, no
change is needed and O7's trust-policy clause is simply confirmed as
already correct. If it trusts the old mutable-form subject, any
broader subject (any ref, any repository), or carries no `sub`
condition at all, it needs changing to the JSON above before child D
can rely on I2.
