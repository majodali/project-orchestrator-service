# Deploy runbook

<!-- Written before any owner action named below is requested — the
     spec requires this ordering (I8), not just as a nicety. Every
     step a human must take is one of O1, O2, O3, O4, or O5 from the
     [orchestration-service plan](https://github.com/majodali/project-orchestrator/blob/main/docs/plans/orchestration-service.md#what-this-environment-can-deliver-and-what-is-the-owners).
     A step this document asks for that is not one of O1–O6 is a
     runbook defect, to be fixed here, not narrated at the gate. -->

This is the procedure that takes a stranger from an empty AWS account
to a deployed, authenticated MCP endpoint answering the
`service_identity` tool (chunk 1 child B, node P2-N008 — the
reachability slice), the `plan_read` tool (chunk 1 child C, node
P2-N009 — the first real plan-state read, through an installed GitHub
App), and the write path — `node_update`, `task_open`, `task_close`,
`decision_open`, `decision_close` (the rebuild plan's milestone 3).
**The service writes git only under its allowlist** (the state file,
its three renderings and the journal, `src/model/store.ts`): each write
tool validates the result, refuses a violation with nothing
committed, and otherwise makes one commit on the default branch as
the installed GitHub App. The one owner action the write path adds
is the App's `Contents: Read and write` permission (Step 2); there is
no lease, no DynamoDB table, and no new secret or environment
variable.

## What you need before you start

- An AWS account and a chosen region (**O1**). Any region that offers
  Lambda and HTTP API works; there is nothing region-specific in
  `template.yaml`.
- AWS credentials for that account available to your shell (however
  you normally authenticate — this runbook does not prescribe a
  method).
- A GitHub account with permission to create and install a GitHub App
  on `majodali/project-orchestrator` (**O3**).
- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
  and the AWS CLI, installed locally.
- Node.js 22+ and this repository cloned, with `npm install` already
  run (`sam build`'s esbuild step needs `node_modules` present).

Nothing above requires an agent session; this is what the owner does
alone, in one sitting.

## Step 1 — Mint the bearer client token and store it (O4, part 1)

The client secret the enlistment file (`.mcp.json`) presents to the
service. Generate one and store it in AWS Secrets Manager — the
service reads it from there only at deploy time (see `template.yaml`'s
`AuthTokenSecretName` parameter and the `MCP_AUTH_TOKEN` dynamic
reference); it is never a literal in this repository or in the
coordinating repository.

```sh
TOKEN=$(openssl rand -base64 32)
aws secretsmanager create-secret \
  --region "$AWS_REGION" \
  --name project-orchestrator-service/mcp-auth-token \
  --secret-string "$TOKEN"
```

**Verify:** `aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id project-orchestrator-service/mcp-auth-token --query SecretString --output text` prints the same value you generated. Keep `$TOKEN` — you need it again in Step 5; it does not need to be re-read from Secrets Manager for that.

## Step 2 — Configure GitHub App access (O3)

`plan_read` reads the coordinating repository's state file, and the
write tools commit to it, through a GitHub App installation with
`contents: read and write` — decision 6 of the p2-n002 plan and
decision 2 of the rebuild plan, never a personal access token.

1. Create the App: GitHub → **Settings → Developer settings → GitHub
   Apps → New GitHub App**. Repository permissions: **Contents:
   Read and write** (read-only was enough until the rebuild's
   milestone 3; an App created earlier needs the permission raised
   and the new permission approved on its installation). Since
   2026-11-11 also **Pull requests: Read and write**, because the
   service merges a node's pull requests when the node is accepted,
   and opens one for a branch that has none; and **Checks:
   Read-only**, so the view's header can show the check status of
   the commit it reads (without it the header says "unavailable" and
   everything else works). Leave the Webhook section as it is for
   now — uncheck "Active" or leave the URL blank — the service's own
   route needs the deployed endpoint (Step 3) before it can be
   pointed at it: see "Configure the GitHub webhook" under Step 3.
2. Generate a private key for the App (App settings → **Generate a
   private key**) — this downloads a `.pem` file once; it cannot be
   downloaded again later.
3. Install the App on `majodali/project-orchestrator` (**Install
   App**, select the repository — not "all repositories"), and on
   each other repository whose pull requests the plan's tasks carry,
   or that joins the deployment's project list (node P2-N054, "Adding
   a project" under Step 3): today `majodali/project-orchestrator-service`.
   The service writes files only in a repository on its project list;
   on the others it only reads and merges pull requests. Which
   installation backs a given repository is resolved through the App
   itself at request time — nothing here is recorded against a
   specific repository.
4. Record the App's numeric **ID** (General settings page) — **not
   secret**. There is no installation ID to record: the service
   resolves it per repository, per call.
5. Store the private key in Secrets Manager, the same pattern as
   Step 1's token:

```sh
aws secretsmanager create-secret \
  --region "$AWS_REGION" \
  --name project-orchestrator-service/github-app-private-key \
  --secret-string file:///path/to/the-downloaded-key.pem
```

**Verify:** `aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id project-orchestrator-service/github-app-private-key --query SecretString --output text | head -1` prints `-----BEGIN RSA PRIVATE KEY-----` (or `-----BEGIN PRIVATE KEY-----`). Keep the App ID — you need it again in Step 3; the private key does not need to be re-read from Secrets Manager for that. Delete the local `.pem` file once it is stored (it is a real credential; do not leave it in a working tree — `.gitignore` already excludes `*.pem`, but "excluded from git" is not "does not exist on disk").

## Step 3 — Deploy (O2)

One command, `scripts/deploy.sh`, wraps `sam build` and `sam deploy`
with this chunk's required parameters:

```sh
export AWS_REGION=us-east-1                                       # the region from O1
export AUTH_TOKEN_SECRET_NAME=project-orchestrator-service/mcp-auth-token   # from Step 1
export GITHUB_APP_ID=123456                                       # from Step 2
export GITHUB_APP_PRIVATE_KEY_SECRET_NAME=project-orchestrator-service/github-app-private-key   # from Step 2
export MCP_PROJECTS=majodali/project-orchestrator                 # node P2-N054, see "Adding a project" below
export VIEW_TOKEN_SECRET_NAME=project-orchestrator-service/view-token   # from O-view-1, "The web view" below
./scripts/deploy.sh
```

`VIEW_TOKEN_SECRET_NAME` names the web view's token (node P2-N021).
Without it the script warns, and `sam deploy` refuses the update for
the missing `ViewTokenSecretName` parameter, which has no default.

### Configure the GitHub webhook (O-N025-3, node P2-N025, C5; P5-N096 child A, D601)

The App's Webhook (left unconfigured in Step 2, since the endpoint did
not exist yet) now points at the service's own signed route,
`POST /github/webhook`: a push to a served project's default branch
that touches an owned path and that the service did not make shows in
the view as an alert on the next poll (criterion 18). The same route
also takes `deployment_review`: a workflow run GitHub holds for the
owner's approval at an environment with a required reviewer shows on
the plan page, in the section "Deployments waiting for your approval",
within a second of the delivery (P5-N096, D601 — the owner's chosen
mechanism over a page-load poll of GitHub's Actions API). Both are
**owner action O-N025-3** — a credential only the owner holds — done
once per App, any time after this step's first deploy.

1. Mint the secret and store it, the same pattern as Step 1's token,
   under the `agent/project-orchestrator*` prefix the function's
   execution role already reads (template.yaml's `ReadFireTokens`
   statement, shared with the fire and triager tokens — no template
   change for this):

   ```sh
   WEBHOOK_SECRET=$(openssl rand -base64 32)
   aws secretsmanager create-secret \
     --region "$AWS_REGION" \
     --name agent/project-orchestrator/github-webhook \
     --secret-string "$WEBHOOK_SECRET"
   ```

2. On the App's settings page (Step 2) → **Webhook**: check
   **Active**, set **Webhook URL** to `$ENDPOINT/github/webhook` and
   **Content type** to `application/json`, and paste `$WEBHOOK_SECRET`
   into **Secret**. Under **Permissions & events** → **Subscribe to
   events**, check **Push** and **Deployment review**.

**Verify:** the App's **Advanced** settings page, **Recent Deliveries**
— GitHub sends one test delivery when you save the webhook, and it
shows **200**. A push to a served project's default branch that an
agent session, not this App, makes by hand (R10's exercise) shows a
`200` delivery here too, and the pushed project's version marker
object (`version/<owner>/<repo>.json` in `PlanStateBucket`) carries a
fresh `unexpected`. A workflow run held at an environment with a
required reviewer (such as `ops-apply.yml`'s `apply` job, bound to
`operations`, P2-N223 criterion 3) shows a `200` delivery for
`deployment_review`, and the served project's plan page carries the
run under "Deployments waiting for your approval" until the review is
answered.

### Adding a project (node P2-N054, node P6-N087)

One deployment can serve several repositories, each its own
`/mcp/<owner>/<repo>` endpoint path. Adding one is three things, in
this order:

1. **The state file first.** The repository must already carry
   `orchestration/state.json` (written by `plan-state import` from its
   Backlog) before anything here points at it — this deployment reads
   it, never creates it.
2. **The GitHub App installed on it (O3).** One account-level
   installation serves every repository in the account; nothing is
   configured per repository — the installation is resolved through
   the App itself, at request time, per repository
   (`GET /repos/{owner}/{repo}/installation`).
3. **The repository added to `orchestration/projects.json` in the
   anchor repository.** The anchor is `MCP_PROJECTS`' own first item
   (`MCP_PROJECT` is still accepted as the spelling of a list of one),
   always served whether or not the file lists it; in production that
   is majodali/project-orchestrator. Adding a project is a merged pull
   request there, adding its `owner/repo` to the file's `projects`
   array — **no Deploy, and no `MCP_PROJECTS` change.** The file wins
   whenever it exists and parses; `MCP_PROJECTS` is the anchor and the
   fallback — what a deployment serves if the file is absent, or if a
   read of it fails for any reason other than being absent (a
   transport error, the GitHub App not yet configured there). A file
   that exists but is malformed refuses every call outright, naming
   the file, the commit and what was required, with no fallback: a
   silent fallback there would let an edit change what is served
   without saying so. A merged change to the file can take up to 60
   seconds to be served (the resolved list's own per-instance memo).
   Nothing in GitHub enforces who may change the file today — it is
   the owner's by this plan, this runbook and `CLAUDE.md`; decision
   D810 holds the question of a required check. `service_identity`
   answers the anchor, which of the two supplied the served list, and,
   for the file, the commit it was read at. A deployment with no
   `MCP_PROJECTS`/`MCP_PROJECT` at all still refuses every call, naming
   what was required, file or no file. There is no bare `/mcp` path
   (P2-N059): every call names its own project.

Each project's own `.mcp.json` names its own path,
`/mcp/<owner>/<repo>` (see "Enlisting a repository" in
[how we work](process/how-we-work.md)) — adding a repository to this
list does not change any other repository's enlistment.

It builds with esbuild (`template.yaml`'s `Metadata.BuildMethod`,
bundling `src/lambda.ts`), deploys via CloudFormation
(`--resolve-s3`, so no bucket needs to exist beforehand), and prints
the stack's `Endpoint` output. **Report that URL** — it is the value
`.mcp.json` needs (Step 6) and what this runbook's verification steps
below call `$ENDPOINT`.

**Verify:** the script exits 0 and the printed `Endpoint` is an
`https://…execute-api…amazonaws.com` URL — no stage segment (see "Why
the endpoint has no stage segment" below).

### O-N025-2 — add the fixture project for check 5 (node P2-N134, C2)

The smoke test's fifth check exercises a write against D150's fixture,
`majodali/orchestrator-preview`, through this deployment's own
`/mcp/majodali/orchestrator-preview` path — which this step above
already covers once that repository is added to `MCP_PROJECTS` (its
state file already carries the fixture leaf, P1-N002, "Fixture leaf
for a write"; the App above is already installed on it, O-prev-1). No
new owner action beyond adding it to the list above is needed for
production.

**The pull request's own preview run needs one more.**
`scripts/preview-smoke-env.sh` (node P2-N207, "A new smoke-test
setting" below) reads `WRITE_CHECK_PROJECT` as a required setting out
of `smoke-test.sh` and looks for a repository variable named
`PREVIEW_WRITE_CHECK_PROJECT` — set it to `majodali/orchestrator-preview`
(the same fixture; there is one, shared by production and preview)
once, before any pull request touching `scripts/smoke-test.sh` relies
on its own preview run passing.

### The `live` and `preprod` aliases (node P2-N015)

`$ENDPOINT` now resolves through the `live` Lambda alias, not the
function's bare `$LATEST` — see "Why `live` is a plain alias, and why
`scripts/deploy.sh` reads it back" below. `scripts/deploy.sh` reads
`live`'s current `FunctionVersion` back from AWS before every deploy
and passes it through automatically, so an ordinary deploy leaves
`live` exactly where it was — **provided `live` is already pinned to a
real version, not `$LATEST`.** A first-ever deploy of this node's
`template.yaml` still bootstraps both `live` and `preprod` to
`$LATEST`; see the correction immediately below and "One-time owner
bootstrap" for what that state actually requires before the next
deploy. A second, permanent Lambda alias, `preprod`, is also
provisioned, with its own Function URL (`PreprodEndpoint` in the stack
outputs) — this is what child D's CI pipeline (node P2-N016) deploys and smoke-tests
against before promoting `live`. Promotion itself — repointing `live`
to a tested version — is not part of this script; it is a direct
`aws lambda update-alias` call child D's pipeline makes, never a
stack update.

> **Corrected 2026-09-06 (node P2-N016, task T036, K-011).** This
> section, and "Why `live` is a plain alias..." below, originally
> called a first deploy's `$LATEST` bootstrap for both aliases
> "identical to what production served before this node — nothing
> regresses" and harmless. **That reasoning was wrong.** It is harmless
> only on a deploy where the code does not change. `$LATEST` is
> _mutable_ — while `live` is pinned to it, every ordinary `sam deploy`
> begins serving whatever code that deploy just uploaded the instant
> the function updates, before any smoke test or promotion has run.
> The first real run of this pipeline hit exactly this: the smoke test
> failed (see the 403 troubleshooting entry below), the promote step
> correctly never ran, and production served the untested merge
> anyway — `service_identity` on the production endpoint reported
> `main`'s head, the very commit that triggered the run.
> `scripts/deploy.sh`'s read-back was never broken; it protects an
> invariant ("`live` never points at `$LATEST`") that does not hold
> while `live` is actually pinned there. `scripts/deploy.sh` now
> refuses to deploy — loudly, before invoking `sam` at all — if it
> finds an existing stack's `live` still at `$LATEST`, rather than
> proceed. See "One-time owner bootstrap" immediately below for the
> exact commands to get out of that state, once, by hand.

### One-time owner bootstrap — pin `live` away from `$LATEST` (K-011, node P2-N016)

**Run this once, by hand, before the next deploy.** From node P2-N016
onward, `scripts/deploy.sh` refuses to deploy an existing stack whose
`live` alias is still at `$LATEST` (see the correction above) — this
is what gets a stack that already exists out of that state, without
changing what code is currently running (it only pins the alias that
already serves it):

```sh
export AWS_REGION=<REGION>                       # the region deployed to (O1)
STACK_NAME=project-orchestrator-service          # or whatever STACK_NAME the deploy used

FUNCTION_NAME="$(aws cloudformation describe-stacks \
  --region "$AWS_REGION" --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='McpFunctionName'].OutputValue" \
  --output text)"
echo "$FUNCTION_NAME"

# Confirm the starting state — expect "$LATEST" here:
aws lambda get-alias --region "$AWS_REGION" \
  --function-name "$FUNCTION_NAME" --name live --query FunctionVersion --output text

NEW_VERSION="$(aws lambda publish-version \
  --region "$AWS_REGION" --function-name "$FUNCTION_NAME" \
  --query Version --output text)"
echo "Published version: $NEW_VERSION"           # a plain number, e.g. "3" — never $LATEST

aws lambda update-alias --region "$AWS_REGION" \
  --function-name "$FUNCTION_NAME" --name live \
  --function-version "$NEW_VERSION"

# Confirm — expect that same plain number back, not $LATEST:
aws lambda get-alias --region "$AWS_REGION" \
  --function-name "$FUNCTION_NAME" --name live --query FunctionVersion --output text
```

No `<ACCOUNT_ID>` appears anywhere above, deliberately (S-001/S-002):
every command names the function by its short name, read from the
stack's own `McpFunctionName` output, never by ARN.

**What you should see afterward:** the final `get-alias` call prints a
plain integer, not `$LATEST`. The next `scripts/deploy.sh` run's own
"`live is currently at FunctionVersion=...`" line should print that
same number and proceed, instead of refusing. `preprod` is untouched
by this bootstrap — node P2-N016's own pipeline repoints it on every
deploy regardless, so it needs no equivalent one-time step.

### Why `live` is a plain alias, and why `scripts/deploy.sh` reads it back

`template.yaml`'s `LiveAlias` is a plain `AWS::Lambda::Alias`, not
SAM's `AutoPublishAlias` sugar: `AutoPublishAlias` republishes and
repoints its alias to the newly deployed code on **every**
code-changing deploy, which would serve untested code to production
the instant an ordinary `sam deploy` ran — exactly the failure mode
"deploy, then merge to preprod, then promote" exists to prevent (see
`docs/findings/alias-assumptions.md`, assumption 5, sourced to AWS's
own gradual-deployment documentation). Instead, `LiveAlias`'s
`FunctionVersion` comes from a `LiveVersion` template parameter (no
`Default` as of node P2-N016 — see that parameter's own comment in
`template.yaml` for why), and `scripts/deploy.sh` reads `live`'s real,
currently-deployed `FunctionVersion` back from AWS
(`aws lambda get-alias --name live`) before every
`sam build && sam deploy` and passes that same value back as the
parameter override — so an ordinary deploy declares no change to it
and CloudFormation leaves the alias alone, regardless of what code
changed elsewhere in the template, **provided that value is a real
version and not `$LATEST`** (node P2-N016 — see the correction and
one-time bootstrap above). **Do not pass an explicit `LiveVersion`
override when running this script by hand** — that would defeat the
read-back and risk resetting `live`. Promotion is always a direct
`aws lambda update-alias --name live` call outside this script.

### Why the bundle carries an esbuild banner

`template.yaml`'s `BuildProperties.Banner` (and `package.json`'s
`bundle:lambda` script, the identical bundle for local checking) defines
a real `require` via `node:module`'s `createRequire` before any bundled
code runs. This was added as node P2-N010 rework, fixing a post-deploy
outage: `@aws-sdk/client-dynamodb` (then the write path's lease
store; removed with the lease at the rebuild's milestone 3) reached
`@smithy/node-http-handler`, which is CommonJS and `require()`s Node
builtins; under this template's `--format=esm` there is no ambient
`require`, so esbuild's own dynamic-require shim threw
`Dynamic require of "node:https" is not supported` the instant the
bundle was loaded — every cold start, so every route, including
`/health`, returned API Gateway's own `{"message":"Internal Server
Error"}` rather than the app's. **Do not remove the `Banner` property
or drop `--format=esm`'s banner flag** without re-running
`test/lambdaBundle.test.ts` (which imports the built bundle from a real
ESM subprocess, the only way this defect reproduces) against the
result — a `node -e` check or a plain dynamic import from inside a test
runner will not catch a regression here; see that test's doc comment.
No deploy procedure or parameter changed — `sam build && sam deploy`
(Step 3) is unchanged; a stack deployed before this fix simply needs a
redeploy of this same Step 3 with the fixed `template.yaml`.

### Why the endpoint has no stage segment

The HTTP API's actual stage is fixed to the API Gateway reserved name
`$default` (`template.yaml`'s `HttpApi` resource), not the `Stage`
parameter. This was discovered as a defect after the first deploy:
with a named stage (`StageName: prod`), the invoke URL and every
request's `rawPath` carried a `/prod` prefix
(`/prod/health`, `/prod/mcp`), but `src/httpApp.ts` only ever
registers `/health` and `/mcp` — so every path 404d, even though the
function was being invoked correctly and auth was never reached (the
body was Hono's plain-text `404 Not Found`, not API Gateway's JSON
`{"message":"Not Found"}`). `$default` makes `rawPath` identical to
what the app routes locally, preserving the one-Hono-app,
no-local/deployed-drift design this service is built around. **Do not
"tidy" `template.yaml`'s `HttpApi.Properties.StageName` back to
`!Ref Stage` or any named stage** — that reintroduces this exact
outage. `Stage` still exists as a deployment label (default `prod`)
applied as a resource tag, for telling deployments apart in
CloudWatch/Cost Explorer; it no longer selects the API Gateway stage.
`test/lambda.test.ts` regression-tests the deployed `rawPath` shape
directly against the Lambda handler.

## Step 4 — Verify the deployed endpoint answers, unauthenticated first

```sh
curl -sS -i "$ENDPOINT/health"
```

Expect `200` with a JSON body naming the service and its version. This
isolates "is anything listening" (API Gateway → Lambda wiring) from
"is MCP itself answering" before you touch auth.

**If this fails:** check `aws cloudformation describe-stacks` for
stack status, and `aws logs tail /aws/lambda/<McpFunctionName-from-the-stack-output>` for a Lambda error. Nothing past this point will
work until `/health` does.

## Step 5 — Make the token available as an environment variable (O4, part 2)

On every surface you enlist a session from (local shell, and the web
surface's environment/secrets configuration — mechanism differs by
surface; both need the variable present under the same name
`.mcp.json` references):

```sh
export MCP_AUTH_TOKEN="$TOKEN"     # the value from Step 1
```

## Step 6 — Verify the deployed endpoint over MCP, with and without the token

```sh
# Without a token — expect 401
curl -sS -i -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# With the token — expect 200 and a tools list containing "service_identity" and "plan_read"
curl -sS -i -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"service_identity","arguments":{}}}'

# plan_read against the coordinating repository's real register at its default branch —
# expect 200, a node list, and a sha/ref/fetchedAt in structuredContent
curl -sS -i -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"plan_read","arguments":{}}}'

# There is no write-path check here on purpose: every write tool
# commits to the coordinating repository's default branch, so the
# write path is exercised only by Step 7's real change, never by a
# verification curl.
```

The `service_identity` call's `structuredContent` should report
`commit` as the SHA `scripts/deploy.sh` passed at deploy time —
cross-check against `git rev-parse HEAD` in your clone at the moment
you ran Step 3. The `plan_read` call's `structuredContent.sha` should
match what GitHub shows as `majodali/project-orchestrator`'s default
branch HEAD at the moment you ran it — cross-check on GitHub.

**If `plan_read` returns a tool error naming `GITHUB_APP_ID` or
`GITHUB_APP_PRIVATE_KEY`:** Step 3 was run without Step 2's values (or
they do not match what `template.yaml`'s parameters resolved) —
re-run Step 3 with them set. **If it instead names a repository and
"the GitHub App is not installed on" it:** the installation is
resolved per repository at request time (node P2-N054) — install the
App on that repository (Step 2), or correct `MCP_PROJECTS`.
**If it returns a tool error citing a GitHub API status (401/403/404):**
recheck Step 2 — the App's installation and its `Contents: Read and
write` permission both matter; the private key in Secrets Manager
must be the one downloaded for this same App.

## Step 7 — Enlist a session

Add the `.mcp.json` below to the coordinating repository
(`majodali/project-orchestrator`) — see
`docs/mcp-enlistment.template.json` in this repository for the exact
shape and where it goes; enlisting the coordinating repo itself is
the Orchestrator's/owner's change, not this repository's, so it is
proposed rather than committed here.

```json
{
  "mcpServers": {
    "project-orchestrator": {
      "type": "http",
      "url": "<ENDPOINT>/mcp/majodali/project-orchestrator",
      "headers": { "Authorization": "Bearer ${MCP_AUTH_TOKEN}" },
      "timeout": 30000
    }
  }
}
```

Clone the coordinating repository fresh in both a local terminal
session and a Claude Code web session, with only `MCP_AUTH_TOKEN` set
in the environment (no other configuration). In each:

1. List tools — `service_identity`, `plan_read`, `node_update`,
   `node_add`, `node_remove`, `task_next`, `task_open`, `task_close`,
   `task_cost`, `decision_open`, and `decision_close` should all appear.
2. Call `service_identity` — it should return within the configured
   timeout, matching Step 6's `curl` output.
3. Call `plan_read` — it should return within the configured timeout,
   matching Step 6's `curl` output, and match what the coordinating
   repository's `docs/plan-register.md` shows on GitHub at the
   reported SHA.
4. Move a real node through a stage with one `node_update` call —
   the commit appears on the coordinating repository's `main` as the
   App, and `/view` shows the node at the new SHA (the rebuild plan's
   milestone 3 acceptance); not a routine part of this runbook, named
   here so it is not missed.

**If the web surface cannot reach the endpoint** (a platform egress
block, not an auth or deploy problem — distinguishable because the
same call succeeds from the local surface and from `curl`): that is
**O5**, an allowlist or connector-routing change the platform
requires. Apply it and repeat this step; if the platform makes it
impossible rather than merely requiring configuration, stop and record
that as a finding against R11 rather than continuing.

## Step 8 — Cold and warm latency (G7)

With the endpoint deployed and idle for at least 10 minutes (Lambda
has scaled to zero), time the identity call twice in a row, then do
the same for `plan_read` (its GitHub round trips make it the more
latency-sensitive of the two — see `template.yaml`'s `Timeout` note):

```sh
time curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"service_identity","arguments":{}}}'
# repeat immediately — this second call is warm
time curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"service_identity","arguments":{}}}'

# Let the function scale back to zero again before timing plan_read cold.
time curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"plan_read","arguments":{}}}'
# repeat immediately — warm, and the installation token is now cached in memory too
time curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$ENDPOINT/mcp/majodali/project-orchestrator" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"plan_read","arguments":{}}}'
```

Record all four measured numbers here, then set `.mcp.json`'s
`timeout` comfortably above the highest cold figure (the template
above ships a conservative placeholder of 30000 ms — treat it as
provisional until both tools have been measured):

| Measurement                    | Value                                                   | Measured |
| ------------------------------ | ------------------------------------------------------- | -------- |
| `service_identity` cold        | **~1.70 s**                                             | yes      |
| `service_identity` warm        | **~0.35–0.60 s**                                        | yes      |
| `plan_read` cold               | not yet measured (Step 8 not yet run)                   | no       |
| `plan_read` warm               | not yet measured (Step 8 not yet run)                   | no       |
| Configured `.mcp.json` timeout | 30000 ms (ample headroom above the ~1.70 s cold figure) | —        |

First measurements, taken from a cloud session against the deployed
endpoint **before** the `$default`-stage fix (node P2-N008 rework,
this document's "Why the endpoint has no stage segment" note) — every
call in that session 404d (Hono never matched the stage-prefixed
`rawPath`), but the round trip being timed here is API Gateway +
Lambda cold/warm start, which that fix does not touch, so these
figures still stand. Re-measure once the fix is redeployed if a more
precise number is wanted; the 30s enlistment timeout has ample
headroom over either figure regardless.

`plan_read`'s cold and warm latency are **unmeasured**. No figure
from this step's `plan_read` timing has been recorded, so the table
carries none for either. The Backlog entry "Measure `plan_read`'s
cold and warm latency by `docs/runbook.md` Step 8" carries the
measurement.

> **Corrected 2026-10-29 (task T051, K-011).** This paragraph said
> the `plan_read` figures could not be measured until owner action O3
> (Step 2) and a redeploy (Step 3), and the two table rows said O3 was
> outstanding. The owner completed O3 and redeployed on 2026-08-30,
> so that has not been the reason since. A warm figure of 0.82–0.94 s
> over three calls was observed that day through a session's MCP
> client (the coordinating repository's Backlog, node P2-N009's
> entry). That observation did not follow this step's procedure, so
> the warm row stays unmeasured.

## The web view (node P2-N021)

The service also serves the plan as web pages, for a desktop browser.
Since the rebuild's milestone 2 (the coordinating repository's
`docs/plans/rebuild.md`) the pages read one file of the coordinating
repository at one commit, `orchestration/state.json`, through the same
GitHub App `plan_read` uses. Nine routes, two of which write: the
decision answer and the node action below go through the same service
writes as any other task.

### Which address to use (node P2-N069)

Sign in and work from `$ENDPOINT` — the production endpoint (the
`live` alias, routed through the HTTP API), the same address
`.mcp.json` enlists against and `/mcp/<owner>/<repo>` answers from. Not
`$PREPROD_ENDPOINT`, the `preprod` Function URL: child D's
deploy-and-smoke-test sequence (node P2-N016) repoints it to a new,
unpromoted version on every deploy, so a page left open there can go
stale, point at a commit that never reached `live`, or vanish mid-deploy.

Once the owner's custom domain is live (node P2-N290, "Setting up the
owner's custom domain" below), `https://orchestrator.collab-build.net`
answers every path `$ENDPOINT` does — `/view`, `/health`,
`/mcp/<owner>/<repo>` — at the same root, with its own TLS
certificate. `$ENDPOINT`, the execute-api address, keeps answering
too: nothing here, `.mcp.json`, any scheduled task, or the GitHub
App's webhook moves to the new address on its own. Each repository's
`.mcp.json`, this file's own `README.md` link, and the webhook URL
move to the new address only when the owner later asks for that, each
its own change (the node's plan, §5).

Before node P2-N069, `template.yaml` routed only `GET /view`,
`GET /view/sign-in`, `POST /view/sign-in`, `GET /view/node/{nodeId}`
and `GET /view/task/{taskId}` at the production gateway; the view's
own script (`GET /view/app.js`), its version poll (`GET /view/version`)
and its two write routes (`POST /view/decision/{id}/close`,
`POST /view/node/{id}/action`) answered API Gateway's own
`{"message":"Not Found"}` there, though `src/httpApp.ts` had always
registered them. The preprod Function URL has no such gap — it
forwards every path to the Lambda unfiltered — which is why the owner
used it for the view instead: the buttons and the live update only
ever worked there. Node P2-N069 routed the missing paths at the
gateway, so that gap is closed; use the production endpoint now.

| Method and path                                          | Answers                                                                                                                                                                                                                                        |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /view/sign-in`                                      | the sign-in form                                                                                                                                                                                                                               |
| `POST /view/sign-in`                                     | the exchange of the view token for the view cookie                                                                                                                                                                                             |
| `GET /view`                                              | the index: one row per project this deployment serves, each with its offered, in-flight and waiting-on-the-owner counts and a link to its tree (node P2-N057)                                                                                  |
| `GET /view/<owner>/<repo>`                               | that project's tree page: every node in its tree with its class and outcome, what waits on the owner marked in context and unfolded, the problems `check` reports; `?ref=<branch, tag or SHA>` reads that ref, `?open=` picks what is unfolded |
| `GET /view/<owner>/<repo>/node/<node ID>`                | a node page: class and stage, outcome, position, dependencies, documents, decisions and tasks                                                                                                                                                  |
| `GET /view/<owner>/<repo>/task/<task ID>`                | a task page: the task's fields and notes                                                                                                                                                                                                       |
| `GET /view/app.js`                                       | the view's one first-party script, served with a script content type                                                                                                                                                                           |
| `GET /view/<owner>/<repo>/version`                       | that project's default branch's SHA, for the script to poll; answered from a 10-second memory so several tabs cost one read of GitHub                                                                                                          |
| `POST /view/<owner>/<repo>/decision/<decision ID>/close` | the owner's answer to an open decision, committed through that project's store alone                                                                                                                                                           |
| `POST /view/<owner>/<repo>/node/<node ID>/action`        | one lifecycle action on a node (approve its start, lift its hold, accept its review), committed through that project's store alone                                                                                                             |

Node P2-N057 moved the tree, node and task pages under a project path,
one per project this deployment serves, and made `GET /view` the
index over them. The old, single-project `GET /view/node/<node ID>`
and `GET /view/task/<task ID>` redirect to the first project's, so a
bookmark keeps working; the old `GET /view/version` they once polled
keeps answering the first project's SHA.

The view has its own credential, the **view token**. It is held in
Secrets Manager apart from the MCP bearer token, and
`/mcp/<owner>/<repo>` refuses it. Sign-in exchanges it for the **view
cookie**: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/view`, valid
30 days, signed with a key derived from the view token. Every `/view`
route answers `500` while `VIEW_TOKEN` is unset or equal to
`MCP_AUTH_TOKEN`; `/mcp/<owner>/<repo>` keeps answering.

Four owner actions put it in production, O-view-1 to O-view-4, and one
more, O-view-5, closes it. Do O-view-1 to O-view-3 before merging the
pull request that adds the view (O-view-4). Otherwise the deploy goes
red and `live` stays where it was.

To see a page change before it deploys, preview the view from fixture
files and screenshot it locally (README.md, "Trying it locally",
"Previewing the web view").

### Setting up the owner's custom domain (node P2-N290)

`DomainName` and `HostedZoneId` are `template.yaml`'s two parameters
for this, both defaulting to `""` — unset, the stack declares no
domain resource and nothing here changes. In order:

1. Paste the new `ops-project-orchestrator-service-boundary` version
   (O11(h) above) and make it the default version.
2. Merge this node's pull request. The deploy it triggers creates
   nothing new yet — `DOMAIN_NAME` and `HOSTED_ZONE_ID` are still
   unset at that point.
3. Read the plan diff of the next Ops apply run and approve its
   `operations` environment (O11's apply job): the four new
   statements (ACM and Route 53) reach the deploy role and its
   boundary this way, never by a console paste.
4. Set the `SERVICE_DOMAIN_NAME` and `SERVICE_HOSTED_ZONE_ID`
   repository variables (`orchestrator.collab-build.net` and the
   hosted zone's id) and re-run Deploy. This requests the certificate,
   waits for CloudFormation to validate it over DNS in the named
   hosted zone, and creates the API Gateway domain name, the root
   mapping, and the alias record.
5. Sign in once at `https://orchestrator.collab-build.net/view` — a
   fresh sign-in, because the view cookie carries no `Domain`
   attribute and so belongs to the host that set it.

**Removing the domain again.** Clear both `SERVICE_DOMAIN_NAME` and
`SERVICE_HOSTED_ZONE_ID` (the repository variables) and run Deploy:
`HasDomain` goes false, and CloudFormation deletes the alias record,
the API mapping, the domain name, and the certificate, in that
dependency order — the stack returns to the execute-api address alone,
and nothing else in it changes.

**If the first domain deploy does not finish.** The certificate's DNS
validation is the one step in this that can wait on something outside
AWS (the owner's own DNS, if the hosted zone is not already fully
delegated) — a stack can sit `UPDATE_IN_PROGRESS` for that. Clearing
the two variables and running Deploy again does **not** recover this:
the deploy role holds no `cloudformation:CancelUpdateStack` and none
of the fourteen `cloudformation:*` actions it does hold run against a
stack CloudFormation already considers mid-update, so `sam deploy`
itself is refused until that update ends. Cancel the stack update by
hand first — AWS console → **CloudFormation** → the
`project-orchestrator-service` stack → **Stack actions** → **Cancel
update** — with the owner's own console credentials, the same way
O11's boundary pastes are the owner's own; only then clear the two
variables and run Deploy.

### O-view-1 — mint the view token and store it

Use a value different from the MCP bearer token of Step 1.

```sh
VIEW_TOKEN=$(openssl rand -base64 32)
aws secretsmanager create-secret \
  --region "$AWS_REGION" \
  --name project-orchestrator-service/view-token \
  --secret-string "$VIEW_TOKEN"
```

**Verify:** `aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id project-orchestrator-service/view-token --query SecretString --output text` prints the same value. Keep it where you keep passwords: you type it once per device, every 30 days.

### O-view-2 — grant the deploy role read on that secret

CloudFormation resolves the view token's dynamic reference with the
deploy role, and the smoke test's fourth check reads the secret with
it. [`docs/deploy-role-permissions.md`](deploy-role-permissions.md)'s
policy now lists the secret in its
`SecretsForDeployTimeResolutionAndSmokeToken` statement. Add the same
line to the policy applied to the role:

1. AWS console → **IAM** → **Roles** →
   `project-orchestrator-service-deploy` → **Permissions**.
2. Open the policy that holds the statement
   `SecretsForDeployTimeResolutionAndSmokeToken` → **Edit** → **JSON**.
3. Add this line to that statement's `Resource` list, with your region
   and account ID:
   `"arn:aws:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:project-orchestrator-service/view-token-*"`
4. **Next** → **Save changes**.

**Verify:** the statement lists three secrets: `mcp-auth-token-*`,
`github-app-private-key-*` and `view-token-*`.

### O-view-3 — add the repository variable

In `majodali/project-orchestrator-service`: **Settings** → **Secrets
and variables** → **Actions** → **Variables** → **New repository
variable**. Name `VIEW_TOKEN_SECRET_NAME`, value
`project-orchestrator-service/view-token`. It is a secret's name, not
a secret value. The deploy workflow maps it to `scripts/deploy.sh`
and the smoke test (the O8 table above).

### O-view-4 — review and merge the pull request

Merge it to `main` (RU-009, work reaches `main` by pull request). The
push runs the deploy workflow. Its smoke-test step now runs four
checks. Check 4 reads the view token from Secrets Manager, signs in
against the preprod Function URL, requests `/view`, and requires
`200` and a 40-character SHA in the page's header. It prints
`OK — /view returned 200 at commit <SHA>.` on success, and
`SMOKE FAILURE (check 4/4, ...)` otherwise.

The first green run of all four checks is deploy run `41507069450`,
attempt 3. It ran on 2026-11-02, from 22:50:51 to 22:53:12 UTC. Check 4 passed
against the preprod Function URL, and `live` moved from version 7 to
version 8. The log reads:

```text
OK — /view returned 200 at commit 5bc3fb8deebd2a341fa85ec5591f125506ca3527.
live now points at version 8 (promoted from 7).
```

The SHA is the coordinating repository's `main`, the tree the view
read. This repository's `main` was at `22fa51d`.

### Signing in

1. Open `$ENDPOINT/view/sign-in`, the production endpoint from Step 3
   with `/view/sign-in` added.
2. Paste the view token into the one field and press **Sign in**. The
   page goes to the index of this deployment's projects; follow a
   project's own link to its plan tree.
3. The cookie lasts 30 days on that browser. After that, or after a
   rotation, the tree sends you back to sign-in.

Each page names the ref you asked for, the full commit SHA and the
fetch time. Reloading follows a branch to its newest commit. Add
`?ref=<SHA>` to stay on one commit. Each title links to its node page
at the same `ref`.

### What the pages show

Every page renders `orchestration/state.json`, the state file, at the
page's SHA, through the model package `src/model/` that also provides
`plan-state check`. The state file is the progress truth during the
rebuild, under the deviation from K-003 (the Backlog is the single
source of progress truth) recorded in the coordinating repository's
Classification; each page's source line says so and links the file at
the SHA.

- **The tree page** is the plan hierarchy. A line of counts opens it
  (nodes waiting on the owner, open decisions, in flight, waiting on a
  dependency, blocked, done), then every node in its tree: a badge for
  the node's class, its title linked to its node page, its identifier
  small, its stage or its done date, its one-sentence outcome. A node
  waiting on the owner, by a hold or because its start needs approval,
  is highlighted with its reason; every ancestor carries a flag
  counting such nodes below it; open decisions sit under their node.
  The paths to those nodes are unfolded on load and the rest is folded.
  `?open=active` also unfolds what is in flight, `?open=all`
  everything, `?open=roots` nothing below the roots. A "Problems
  found" section at the bottom lists what `plan-state check` reports
  for the file at that commit. A file that is not JSON or fails the
  schema shows the problems and nothing else.
- **A node page** shows the node's place: its parents as crumbs, its
  class and stage, its outcome and note, its parent, children and
  documents at the SHA, what it waits on and what waits on it, its
  decisions open and closed, and its tasks as a table with pull
  request links.
- **A task page** shows the task's fields and its notes.

The Markdown registers are not read: they are renderings of the same
file, made by `plan-state render` in the coordinating repository.

### Rotating the view token: O-view-1 and O-view-3 again

Rotation signs every device out, since the cookie key derives from the
token. Do it when a device is lost or the token may have leaked.

Store the new token under a **new** secret name. CloudFormation
resolves a dynamic reference only when the resource holding it
changes, and a new value under the same name changes nothing in the
template, so a redeploy alone would keep serving the old token. A new
name changes the `ViewTokenSecretName` parameter, which updates the
function. The O-view-2 grant ends in `view-token-*`, so it already
covers the new name.

1. O-view-1 again, under a dated name:

   ```sh
   NEW_VIEW_TOKEN=$(openssl rand -base64 32)
   aws secretsmanager create-secret \
     --region "$AWS_REGION" \
     --name project-orchestrator-service/view-token-2026-11 \
     --secret-string "$NEW_VIEW_TOKEN"
   ```

2. O-view-3 again: set the repository variable
   `VIEW_TOKEN_SECRET_NAME` to `project-orchestrator-service/view-token-2026-11`.
3. Deploy. The next merge to `main` does it (O-view-4), or Step 3 run
   by hand with `VIEW_TOKEN_SECRET_NAME` set to the new name (O2).
4. Sign in again on each device. Once the old token is refused, delete
   the old secret:
   `aws secretsmanager delete-secret --region "$AWS_REGION" --secret-id <the old name>`.

### Latency of the view's pages (V22)

Measured against the production endpoint, `live`. Sign in once with
curl to get a cookie, then time each page cold and warm. The commands
below time the coordinating repository's own tree,
`"$ENDPOINT/view/majodali/project-orchestrator"`; time the node page
and the task page the same way, each after its own idle period, with
`"$ENDPOINT/view/majodali/project-orchestrator/node/P2-N021"` and
`"$ENDPOINT/view/majodali/project-orchestrator/task/T094"` in its
place. The bare `/view` (the index over this deployment's projects,
node P2-N057) is a separate, cheaper page: one read per project, not
the renderings below. Time the sign-in page with
`"$ENDPOINT/view/sign-in"` and no cookie. From
task E3, the tree page reads two files (the register and the Project
model instance) and the node page five (the register, the Cost log, the
journal, the plan its line links and the instance); the task page reads
two (the Cost log and the journal). P2-N021's line links no plan, so its
node page reads four.

```sh
printf '%s' "$VIEW_TOKEN" | curl -sS -o /dev/null -D /tmp/view-headers \
  -X POST "$ENDPOINT/view/sign-in" --data-urlencode "token@-"
COOKIE=$(sed -n 's/^[Ss]et-[Cc]ookie: \(po_view=[^;]*\).*/\1/p' /tmp/view-headers | tr -d '\r')
TREE="$ENDPOINT/view/majodali/project-orchestrator"
# Leave the function idle at least 10 minutes, then (cold):
curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' -H "Cookie: $COOKIE" "$TREE"
# Immediately again (warm):
curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' -H "Cookie: $COOKIE" "$TREE"
rm /tmp/view-headers
```

A cold request includes the Lambda cold start, an installation-token
mint, resolving the ref, and reading the page's files. A warm request
reuses the token and, at an unchanged SHA, the files' content.

| Page                                                                          | Cold           | Warm           | Measured |
| ----------------------------------------------------------------------------- | -------------- | -------------- | -------- |
| `GET /view/sign-in`, sign-in page                                             | not measured   | not measured   | no       |
| `GET /view`, tree                                                             | not measurable | not measurable | no       |
| `GET /view/node/P2-N021`, node page                                           | not measurable | not measurable | no       |
| `GET /view/task/T094`, task page                                              | 3.374777 s     | 0.993619 s     | yes      |
| `GET /view`, tree with the model's two renderings (E3)                        | 3.639131 s     | 1.252417 s     | yes      |
| `GET /view/node/P2-N021`, node page with resources and edge dependencies (E3) | 3.918084 s     | 1.050819 s     | yes      |

The owner measured the three rows marked yes on 2026-11-03, with the
commands above, in the owner's shell. The target was the production
endpoint at function version 8. Version 8 carries tasks E1 to E3. Each figure is
curl's `time_total` as pasted, and each request returned `200`. Task E3
does not change the task page, so its row is task E2's.

`live` reached version 8 before any measurement. The tree without the
model's renderings (task E1) cannot be timed as such. Nor can the node
page without resources (task E2). Those two rows are not measurable,
and the two E3 rows replace them.

The sign-in page was not measured. The owner times the sign-in page
at the demonstration (V30, O-view-5). No dispatched session holds the
view token or AWS credentials.

### Every human action is O-view-1 to O-view-5

Every human action the view needs is O-view-1 to O-view-5. O-view-5 is
the owner's demonstration at the end of node P2-N021: on a phone, on
the production endpoint, sign in, open the tree, drill to a node and a
task, and check three facts against git. A step this section asks for
that is not one of the five is a runbook defect.

## CI deploy prerequisites: owner actions O7 and O8 (node P2-N016)

Node P2-N012's child D — `.github/workflows/deploy.yml`, the
`push`-triggered deploy-smoke-promote workflow — invokes
`scripts/deploy.sh` exactly as Step 3 above does, but from GitHub
Actions rather than a human's shell. Two owner actions clear the way
for it to run at all; this section documents them (O9 and O10, the
first actual run and making the checks required, are separate and
still block the node's own `done`, not covered here).

### O7 — the deploy role's permissions and trust policy

Apply the IAM policy in
[`docs/deploy-role-permissions.md`](deploy-role-permissions.md) to
`arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-deploy`,
and confirm (or correct) that role's trust policy against that
document's "Does the OIDC trust policy need changing?" section. That
document also names the `secretsmanager:GetSecretValue` grant this
step needs on both `project-orchestrator-service/mcp-auth-token` (the
smoke test's bearer token) and
`project-orchestrator-service/github-app-private-key` (needed for
`sam deploy` itself to resolve `template.yaml`'s dynamic reference,
not only for the smoke test) — do not grant only the first and assume
the second is covered by something else.

### O7, amended — add the plan-state bucket statement (node P2-N188)

Node P2-N135 added `PlanStateBucket` to `template.yaml` without this
page's O7 policy granting any action on it, so every deploy that
creates or updates the stack from that commit on fails `CREATE_FAILED`
on `PlanStateBucket`, 403, `s3:CreateBucket` denied (the full event is
quoted in `docs/deploy-role-permissions.md`'s `PlanStateBucketManagement`
entry). Apply the fix to the deploy role already in production, and to
its preview counterpart, which fails the identical way:

1. AWS console → **IAM** → **Roles** →
   `project-orchestrator-service-deploy` → **Permissions**.
2. Open the policy that holds
   [`docs/deploy-role-permissions.md`](deploy-role-permissions.md)'s
   statements → **Edit** → **JSON**.
3. Add that document's `PlanStateBucketManagement` statement, verbatim,
   with your region and account ID (this statement needs no `<REGION>`
   substitution — S3 bucket ARNs carry none).
4. **Next** → **Save changes**.
5. Repeat steps 1–4 for `project-orchestrator-service-preview-deploy`,
   using
   [`docs/deploy-role-permissions-preview.md`](deploy-role-permissions-preview.md)'s
   own `PlanStateBucketManagement` entry (the same actions, a
   different `Resource`).

**Verify:** re-run the failed workflow run (or push a new commit, or
dispatch `.github/workflows/preview.yml` again) and confirm
`PlanStateBucket` reaches `CREATE_COMPLETE` (or, on a later change,
`UPDATE_COMPLETE`) rather than `CREATE_FAILED`, on both the production
and the preview stack.

### O8 — the deploy workflow's repository variables

GitHub repository, organization, and environment **configuration
variables** (the `vars` context) may not start with `GITHUB_`
(GitHub's own naming rule — see "Where `GITHUB_` may and may not
appear" below). `scripts/deploy.sh` requires two environment
variables whose names do start with `GITHUB_`
(`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_SECRET_NAME` — see that
script's own header comment; the installation ID is no longer
configured at all, node P2-N054 — it is resolved per repository
through the App itself). The fix is a naming layer, not a script
change: the owner stores the App-related values under different,
unprefixed repository-variable names, and the deploy workflow's `env:`
block maps each one back to the name `scripts/deploy.sh` actually
requires. This keeps criterion I1 intact — the same script, the same
required variable names, run by CI exactly as a human runs it.

Create these repository variables (repository **Settings** →
**Secrets and variables** → **Actions** → **Variables** tab →
**New repository variable**, in `majodali/project-orchestrator-service`).
None is a secret value — each is a region, a stack label, a secret's
_name_, a GitHub App's public identifier, or an IAM role ARN (not a
secret category — see the row's own note below), exactly as decision
"O8" in the plan describes:

| Repository variable name                     | Feeds `scripts/deploy.sh`'s                                                                                                                          | Value                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `AWS_REGION`                                 | `AWS_REGION`                                                                                                                                         | the region chosen under O1                                                                                   |
| `AUTH_TOKEN_SECRET_NAME`                     | `AUTH_TOKEN_SECRET_NAME`                                                                                                                             | `project-orchestrator-service/mcp-auth-token` (Step 1)                                                       |
| `SERVICE_GITHUB_APP_ID`                      | `GITHUB_APP_ID`                                                                                                                                      | the App's numeric ID (Step 2)                                                                                |
| `SERVICE_GITHUB_APP_PRIVATE_KEY_SECRET_NAME` | `GITHUB_APP_PRIVATE_KEY_SECRET_NAME`                                                                                                                 | `project-orchestrator-service/github-app-private-key` (Step 2)                                               |
| `MCP_PROJECTS`                               | `MCP_PROJECTS`                                                                                                                                       | the deployment's project list (node P2-N054; see "Adding a project" in Step 3)                               |
| `VIEW_TOKEN_SECRET_NAME`                     | `VIEW_TOKEN_SECRET_NAME`                                                                                                                             | `project-orchestrator-service/view-token` (O-view-3; see "The web view" below)                               |
| `PREVIEW_DEPLOYS`                            | `PREVIEW_DEPLOYS`                                                                                                                                    | optional (node P2-N074; see "Preview deployments" below); unset means no repository has a preview configured |
| `AWS_DEPLOY_ROLE_ARN`                        | not fed to `scripts/deploy.sh` — read directly by `.github/workflows/deploy.yml` and `.github/workflows/oidc-preflight.yml`'s `role-to-assume` input | the deploy role's full ARN, `arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-deploy` (O7)        |

> **Added 2026-09-02 (node P2-N016, task T034).** This section
> originally listed five repository variables; `AWS_DEPLOY_ROLE_ARN`
> is a sixth, found while building the two workflows this variable
> table now feeds. Both need the deploy role's full ARN for
> `aws-actions/configure-aws-credentials`, and S-001 forbids writing
> the real AWS account number into any file a session authors — so
> neither workflow can hardcode it. An ARN is not a secret _value_ in
> the sense S-001 governs (the same category as the account-scoped
> ARNs already written throughout `docs/deploy-role-permissions.md`),
> so a repository variable, not an Actions secret, is the right home
> for it — the same reasoning already applied to the other five. This
> is an owner action outside the original O7–O10 list; create it
> before running either workflow.

Only the two App-related names are renamed — `AWS_REGION`,
`AUTH_TOKEN_SECRET_NAME` and `MCP_PROJECTS` already satisfy GitHub's
rule and are stored under the same names `scripts/deploy.sh` expects.
The two chosen names (`SERVICE_GITHUB_APP_ID` and its sibling) are
stated once, here, so they are not renegotiated when child D is
built: they do not start with `GITHUB_`, and the `SERVICE_` prefix
keeps them identifiable as this repository's own App-integration
values rather than a generic `APP_ID` that could collide with an
unrelated variable later.

**The exact `env:` mapping block** — this is the contract child D's
deploy workflow implements, on whichever step invokes
`scripts/deploy.sh`:

```yaml
env:
  AWS_REGION: ${{ vars.AWS_REGION }}
  AUTH_TOKEN_SECRET_NAME: ${{ vars.AUTH_TOKEN_SECRET_NAME }}
  GITHUB_APP_ID: ${{ vars.SERVICE_GITHUB_APP_ID }}
  GITHUB_APP_PRIVATE_KEY_SECRET_NAME: ${{ vars.SERVICE_GITHUB_APP_PRIVATE_KEY_SECRET_NAME }}
  MCP_PROJECTS: ${{ vars.MCP_PROJECTS }}
  VIEW_TOKEN_SECRET_NAME: ${{ vars.VIEW_TOKEN_SECRET_NAME }}
  PREVIEW_DEPLOYS: ${{ vars.PREVIEW_DEPLOYS }}
```

The `VIEW_TOKEN_SECRET_NAME` line was added by node P2-N021 (owner
action O-view-3, "The web view" below); the smoke test's fourth check
reads the same variable. The `PREVIEW_DEPLOYS` line was added by node
P2-N074 ("Preview deployments" below) — optional, so an unset
repository variable still deploys (`vars.PREVIEW_DEPLOYS` answers "",
`scripts/deploy.sh`'s own default for it).

### Where `GITHUB_` may and may not appear

GitHub's variables reference states two different rules, and they are
easy to conflate:

- **Configuration variables** (repository, organization, or
  environment variables set under Settings → Variables — the `vars`
  context) — "Naming conventions for configuration variables": _"Must
  not start with the `GITHUB_` prefix."\_ This is the rule the three
  renamed variables above satisfy.
- **Environment variables** (what a workflow step actually runs with,
  the `env` context) — "Naming conventions for environment variables":
  _"When you set an environment variable, you cannot use any of the
  default environment variable names... If you attempt to override the
  value of one of these default variables, the assignment is
  ignored."_ This is narrower: it bans exactly the enumerated list of
  GitHub's own defaults (`GITHUB_ACTION`, `GITHUB_ACTOR`,
  `GITHUB_REF`, `GITHUB_SHA`, and so on, plus `RUNNER_*`), not every
  name starting with `GITHUB_`. `GITHUB_APP_ID` and
  `GITHUB_APP_PRIVATE_KEY_SECRET_NAME` are not on that list (checked
  against the full table on 2026-09-01) — the `env:` mapping above,
  which sets exactly these two names as environment variables for
  the step that runs `scripts/deploy.sh`, is not itself the naming
  violation; only storing them as _configuration variables_ under
  those names would have been.

**Residual risk.** If GitHub ever adds one of these two names to its
own default-environment-variable list, the `env:` assignment above
would be _ignored_, not rejected — the step would run with whichever
value GitHub's own default carries for that name instead of the
owner's intended one. Whether `scripts/deploy.sh` catches this depends
on what that ignored assignment leaves behind: its guards are the bash
`${VAR:?message}` form —

```sh
: "${GITHUB_APP_ID:?Set GITHUB_APP_ID to the numeric ID of the GitHub App (owner action O3; see docs/runbook.md).}"
```

— which fails closed (non-zero exit, the stated message) when the
variable is **unset or empty**, matching several of GitHub's existing
defaults that are empty outside the event that sets them (e.g.
`GITHUB_BASE_REF` is empty outside `pull_request`; this repository's
deploy workflow triggers on `push`, so a future default with similar
conditional-emptiness would still trip this guard). It does **not**
fail closed if the colliding default happens to carry some other
non-empty value in this workflow's context (as `GITHUB_SHA` or
`GITHUB_REPOSITORY` always do) — the guard can tell "unset or empty"
from "set," but not "set to what I expect" from "set to something
else," and `deploy.sh` would run with that wrong value silently. This
is a real, if currently hypothetical, gap — worth a Backlog note
rather than a script change, since no such collision exists today and
inventing defensive code against a name GitHub has not chosen yet is
premature.

## The deploy, smoke, and promote pipeline (node P2-N016)

`.github/workflows/deploy.yml` runs `scripts/deploy.sh` exactly as
Step 3 does — the deploy step itself is nothing this file does not
already document. What the pipeline adds on top, beyond Step 3 alone
(I8):

1. An OIDC preflight (see "Running the OIDC preflight" below) before
   anything else, so a broken trust policy fails the run clearly
   instead of failing deploy in a way that looks like something else.
2. Publishing a version and pointing the `preprod` alias at it,
   instead of leaving that to a separate manual step.
3. The four-check smoke test against the `preprod` Function URL (see
   "Running the smoke test by hand" below).
4. Promoting `live` — `aws lambda update-alias --name live
--function-version <version>` — only if the smoke test passed, and
   logging the version `live` pointed at before and after.

The preprod Function URL and the pipeline's first observed end-to-end
duration, from the first green run (**G6**):

| Measurement                       | Value                                                                  | Measured                                                                            |
| --------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Preprod Function URL              | `https://7bs53qofvgs7frwn64wd5u6egq0zkybx.lambda-url.us-west-2.on.aws` | run `34045920168` (commit `dc38cdd`)                                                |
| End-to-end pipeline duration (G6) | 1m40s (14 steps)                                                       | run `34045920168`, started `2026-09-06T16:35:10Z`, completed `2026-09-06T16:36:50Z` |

That run's smoke test passed all three checks against the preprod
Function URL above, and its "Promote — repoint live" step logged the
before/after alias repoint this table exists to record — the evidence
that **I4** (production only ever moves by way of a logged,
successful-smoke-test-gated alias repoint, never a silent redeploy)
held on this run:

```
live currently points at version 1.
live now points at version 2 (promoted from 1).
```

### G5 demonstration outcome (node P2-N016, task T037)

Branch `p2-n016-g5-deliberate-smoke-failure` changes one line of
`scripts/smoke-test.sh`'s check 1 so it expects a status code preprod's
`/health` will never return, deliberately failing the smoke test.
Decision 7 requires that this failure actually be exercised — merged,
run, observed red, then reverted — rather than deploying a knowingly
broken version. The plan, once the owner merges that branch and this
one (in that order — this branch's revert is a no-op for the reason
given below, so no further action is needed to restore
`scripts/smoke-test.sh` after the demonstration run):

1. Merge `p2-n016-g5-deliberate-smoke-failure` to `main` and watch the
   resulting `push`-triggered run.
2. Confirm it goes red at "Smoke test — preprod Function URL", check
   1/3, and that "Promote — repoint live" never runs (`live` untouched).
3. Merge `p2-n016-g6-recorded-numbers` (this branch) to `main`, which
   restores `scripts/smoke-test.sh` to its correct, three-check
   form — a no-op merge for that file, since this branch was cut from
   `main` directly and never carried branch 1's change — and lands
   this record.

**Outcome, 2026-09-06 — performed, not reasoned about.** Run
[34066948302](https://github.com/majodali/project-orchestrator-service/actions/runs/34066948302)
on `main` at `2f655ea`, `push`-triggered by the merge of
`p2-n016-g5-deliberate-smoke-failure`. Read back from the Actions API
and the production endpoint, not from anyone's report:

- **The run is red.** Conclusion `failure`, 1m29s.
- **It failed where it was meant to.** Step 13, "Smoke test — preprod
  Function URL", conclusion `failure`, printing:

  > SMOKE FAILURE (check 1/3, /health): GET
  > https://7bs53qofvgs7frwn64wd5u6egq0zkybx.lambda-url.us-west-2.on.aws/health
  > returned 200, expected 204 — DELIBERATE: node P2-N016 criterion G5,
  > task T037.

  Check 1 of 3, so checks 2 and 3 never ran during the
  demonstration.

- **Promotion never happened.** Step 14, "Promote — repoint live",
  conclusion `skipped`. The steps share one job, so a non-zero exit
  from the smoke test stops the job before promotion is reached —
  `live` was not merely left unchanged, the command was never run.
- **Production was untouched.** `service_identity` through the
  production endpoint still reports commit `dc38cdd` — the previous
  promotion — while `main` had already moved to `2f655ea`. The deploy
  step succeeded and `preprod` moved; production did not.

The contrast worth keeping. Run 1 of this pipeline (`34010964352`)
also failed at smoke check 1, with a real 403, and looked like this
demonstration. It was not: production had already moved during that
run, because `live` was pinned to the mutable `$LATEST`. It showed
"red means red" without showing "and production is untouched". The
difference between that run and this one is the whole of criterion
**I4**.

### Rollback

Promotion is a single alias repoint, so rollback is the same command
in reverse. `.github/workflows/deploy.yml`'s "Promote — repoint live"
step logs the version `live` pointed at _before_ the repoint — read
that value from the run's own log (Actions → the failed or
since-regretted run → that step's output) and repoint back to it by
hand:

```sh
aws lambda update-alias \
  --region "$AWS_REGION" \
  --function-name <McpFunctionName from the stack outputs> \
  --name live \
  --function-version <the "before" version logged by the promote step>
```

No redeploy, no `scripts/deploy.sh` run, and no CloudFormation change
is needed or should be made for a bad promotion — a stack update is a
different, larger action than an alias repoint, and this command alone
already puts production back exactly where it was.

### Smoke-test failure

A red run at the "Smoke test — preprod Function URL" step means
exactly one thing: one of the five checks in `scripts/smoke-test.sh`
failed against `preprod`, and the run stopped there — the "Promote —
repoint live" step never ran, so `live` and production are already
untouched (G5). Nothing to roll back. The step's own log names which
check failed (`SMOKE FAILURE (check N/5, ...)`) and, for checks 2, 3
and 5, prints the full MCP response that failed to match, which is
usually enough to diagnose the defect directly. Fix the defect, merge
the fix to `main` the ordinary way, and the next `push` runs the whole
pipeline again from the top — there is no separate "retry just the
smoke test in CI" action; the next real deploy is the retry.

### Running the smoke test by hand

`scripts/smoke-test.sh` is the same script the pipeline runs, runnable
directly from a workstation against either endpoint (I8):

```sh
export SERVICE_URL="$PREPROD_ENDPOINT"   # or $ENDPOINT, for production
export AWS_REGION=us-east-1              # the region from O1
export AUTH_TOKEN_SECRET_NAME=project-orchestrator-service/mcp-auth-token
export VIEW_TOKEN_SECRET_NAME=project-orchestrator-service/view-token
export MCP_PROJECT=majodali/project-orchestrator
export WRITE_CHECK_PROJECT=majodali/orchestrator-preview   # node P2-N134; needs O-N025-2
./scripts/smoke-test.sh
```

Whatever AWS credentials are already configured in the shell are what
`aws secretsmanager get-secret-value` uses to read the bearer token —
the same credential the operator already has for any other `aws`
command in this runbook, not something new to set up. Each of the
five checks prints `OK` on success or `SMOKE FAILURE (check N/5, ...)`
naming what did not match, and the script exits non-zero on the first
failure.

### Running the OIDC preflight

`.github/workflows/oidc-preflight.yml` is `workflow_dispatch`-only —
run it from the repository's **Actions** tab (select the workflow →
**Run workflow**) or `gh workflow run oidc-preflight.yml`, before
merging anything that would otherwise reach `.github/workflows/deploy.yml`
for the first time, or any time the deploy role's trust policy
changes. On success it prints the assumed role's ARN. On failure it
prints the OIDC token's own claims (`sub`, `aud`, `repository`,
`repository_id`, `repository_owner`, `repository_owner_id`, `ref`)
next to this repository's expected `sub` — compare them
character-for-character against
`docs/deploy-role-permissions.md`'s "Does the OIDC trust policy need
changing?" section, which is almost always where the actual fix
belongs (the trust policy, not this workflow). The token itself is
never printed, in either workflow — see that file's own comments for
the mechanism, not just the intent.

## Adding a scheduled task (O1, O2, node P2-N049)

P2-N046 has the service fire one of the owner's scheduled tasks after
every write of its own, instead of a session asking a person to start
one. `orchestration/orchestrator.json` (the coordinating repository)
carries a `fire` section naming, per repository and per role, the
task's `trig_` identifier and the name of the AWS Secrets Manager
secret holding its bearer token — never the token itself. Two tasks
first, planner and implementer in `majodali/project-orchestrator`
(D122); the rest once those are proven.

### O1 — create the scheduled task

In the Claude Code app, create one scheduled task per role and
repository:

1. **Repositories:** the one repository this task's fires are for.
2. **Model:** the role's model, exactly as the coordinating
   repository's `orchestration/orchestrator.json` or `.claude/agents/`
   records it (`docs/process/how-we-work.md`, "The roles").
3. **Saved prompt:** names the role, directs the session to call
   `task_next` with that role and claim whatever it answers, and
   directs it to push to the branch named for the task rather than
   the `claude/`-prefixed default (platform.claude.com/docs/en/api/
   claude-code/routines-fire, read 2026-11-19). The prompt's text
   reaches the fired session labelled untrusted; correctness never
   depends on it (D121) — it exists so the run's History says what it
   was fired for, not to steer the session.
4. Record the task's `trig_` identifier — shown on the task's own page
   in the app, never secret.

### O2 — mint and store the task's token

1. In the task's own API trigger row, generate its bearer token once
   (prefixed `sk-ant-oat01-`, shown once, not retrievable afterward).
2. Store it in Secrets Manager under a name beginning
   `agent/project-orchestrator` — the one prefix the execution role
   reads (`template.yaml`'s `ReadFireTokens` statement,
   `secret:agent/project-orchestrator*`; apart from this repository's
   own secrets, which keep the `project-orchestrator-service/` prefix,
   `docs/deploy-role-permissions.md`'s
   `SecretsForDeployTimeResolutionAndSmokeToken` names three of them;
   D166, P2-N049 rework). For a task on this coordinating repository
   itself, `agent/project-orchestrator/<role>`; for a task on another
   repository, `agent/project-orchestrator/<repo>/<role>`, the
   recommended form majodali/methodology-tools uses today:

   ```sh
   aws secretsmanager create-secret \
     --region "$AWS_REGION" \
     --name agent/project-orchestrator/<repo>/<role> \
     --secret-string "$TOKEN"
   ```

   For the two D122 tasks, on this coordinating repository itself:
   `agent/project-orchestrator/planner` and
   `agent/project-orchestrator/implementer`. This service's own roles
   keep `agent/project-orchestrator-service/<role>` (set in
   `orchestration/orchestrator.json` today) — a third name, still
   inside the one prefix the rule states, as a string.
   The token is never committed, pasted into a session, or logged —
   only its secret's name is settings-file data.

3. In the coordinating repository's `orchestration/orchestrator.json`,
   add the task under `fire.repositories.<owner>/<repo>.<role>`:

   ```json
   {
     "trig": "<the trig_ identifier from O1>",
     "secret": "agent/project-orchestrator/<repo>/<role>"
   }
   ```

   Set `fire.enabled: true` only once every task this section's list
   needs is configured — `plugin/scripts/lib/orchestrate.ts`'s
   `parseSettings` and this service's own `src/fire/settings.ts`
   both check the section's shape (P2-N049, criterion 2); a malformed
   or absent section parses as disabled, never as a crash.

**Verify:** `aws secretsmanager get-secret-value --region "$AWS_REGION"
--secret-id agent/<repository name>/<role>
--query SecretString --output text` prints the token you generated.
The service's execution role can read only secrets under the
`agent/project-orchestrator*` prefix (`template.yaml`'s
`ReadFireTokens` statement on `McpFunction`) — a secret stored under
any other name is unreadable to the fire check, and the deploy role
needs no new permission for this (see
[`docs/deploy-role-permissions.md`](deploy-role-permissions.md)'s note
on that statement).

### Rotating a task's token

Regenerating a task's token in the app revokes the previous one at
once (platform.claude.com/docs/en/api/claude-code/routines-fire,
"Authentication") — unlike the view token (`VIEW_TOKEN_SECRET_NAME`
above), a fire token is read at runtime, not resolved by
CloudFormation at deploy time, so the **same** secret name is updated
in place and no new secret, settings-file edit, or deploy is needed:

```sh
aws secretsmanager put-secret-value \
  --region "$AWS_REGION" \
  --secret-id agent/<repository name>/<role> \
  --secret-string "$NEW_TOKEN"
```

The service caches a token for up to five minutes
(`src/fire/secrets.ts`, `FIRE_TOKEN_CACHE_MS`), so a fire in that
window after regenerating may still carry the revoked token and get a
401 from the endpoint; retry after the cache window passes, or wait
for the next write-triggered fire.

### When firing stops

- **A 429 with `Retry-After`** — the service records it and fires
  nothing for that task until the named time passes (P2-N046, design
  4). No owner action is needed; the node stays unfired until then and
  the next write retries it.
- **A rotated token** — every fire for that task answers 401 until the
  new value is stored under the same secret name (see "Rotating a
  task's token" above) and the cache window passes.
- **Turning firing off** — set `fire.enabled` to `false` in
  `orchestration/orchestrator.json`, or remove the one
  repository/role entry under `fire.repositories` that should stop.
  Either takes effect on the coordinating repository's next write; no
  redeploy of this repository is needed, since the fire check reads
  the settings file fresh from the coordinating repository at the
  commit it has just written (P2-N046, design 2).
- **Too many bare attempts** — a node fired twice with no task opened
  is reported to the owner once, as a decision that gates the node
  (design 3). A fire counts toward that report only once
  `checkAfterMinutes` have passed since it with no task opened by its
  session; until then the pair neither reports nor fires again
  (P2-N161, criterion 1) — the report never refuses the very session
  its own latest fire just started. The one exception is a fire whose
  own call already recorded a `fire-no-session` line (below): there is
  no session that will ever claim it, so it counts toward the report
  at once rather than waiting out `checkAfterMinutes` (P2-N161,
  criterion 3). Closing the report, either "acknowledge" or "fire it
  by hand with Run now", restarts the node's count at the moment that
  answer committed: the very next write's fire check fires the node
  once more if it is still on offer, and opens no new report — except
  on "fire it by hand with Run now"'s own write, which does not fire
  the node, since the owner said they would. Two further bare fires,
  each counted the same way, open one new report after the restart,
  the same way the first one did (P2-N082).
- **A `fire-no-session` line** — a `fired` line with no matching
  `fired-session` line next to it (P2-N154): either the call itself
  failed with something other than a 429 (`reason: "call-failed"`,
  with the HTTP `status` when there was one and a bounded `detail`),
  or it answered 2xx with no session identifier at all
  (`reason: "no-session-id"`). No owner action is needed — the node
  stays on offer and the next write's fire check tries it again, and
  it counts toward the too-many-attempts report at once rather than
  waiting out `checkAfterMinutes` the way any other bare attempt does
  (P2-N161, criterion 3), since there is no session left to wait for.
  The line only tells this gap apart from one the record could not
  otherwise explain (P2-N113's M1): read its `detail` for why the call
  failed, or its `reason` to see the call succeeded and the answer was
  simply empty. A `fired-session` append that itself fails is retried
  once; if the retry also fails, the session id and URL the endpoint
  did answer are logged (CloudWatch, this stack's `McpFunction`), not
  written anywhere recoverable by a tool call — read the log to
  recover it by hand. Either way, a session the service fired that
  finds no `fired-session` line to match falls back to tree order at
  `task_next`, same as any unmatched candidate.

## Setting up the triager (O1, O2, node P5-N044)

P5-N044 has the service fire a second scheduled task — the triager,
on `claude-haiku-5-5` (D335) — after a write whose state shows one of
seven general events (a decision opened for the owner, a second
failed verification in a row on one node, a failed or unread
post-merge check, a fire report, work stalled with nothing on offer
and no task open, the highlights panel gone stale while the plan has
moved on (node P5-N052), or an open task gone quiet (node P2-N211)),
suppressed to at most one fire in `triager.minIntervalMinutes`. Its
own hourly Schedule trigger is the backstop for a suppressed event and
the only evaluator of the `quiet` watch condition (D335) and of the
quiet-task condition (P2-N211) — the service has no clock of its own,
so nothing here adds a timer or a poll (P2-N048, criterion 1); the
triager session's own fire reaches `watch_check_quiet` and
`task_check_quiet` instead. `orchestration/orchestrator.json` (the
coordinating repository) carries a `triager` section naming the task's
`trig_` identifier and secret name, its suppression interval, its own
daily cap, the quiet-task minutes (`quietMinutes`, default 45), which
events it fires on, and `mayClose` — never the token itself. Both the
watch tier and the triager ship behind flags that default off (D336);
this section is the triager's half, mirroring "Adding a scheduled
task" above.

### O1 — create the triager's scheduled task

In the Claude Code app, create one scheduled task:

1. **Repositories:** `majodali/project-orchestrator-service` (this
   repository is where the triager calls `open_decisions`,
   `watch_check_quiet`, `task_check_quiet` and `decision_close`; it
   reads and writes no other repository's state).
2. **Model:** `claude-haiku-5-5` (D335).
3. **Saved prompt:** editing it is the owner's alone (D238); in
   substance it calls `open_decisions`, and for each one closes it
   only if its kind is on `triager.mayClose`, leaves it with one line
   saying why, or sets a watch for the attached assistant's mailbox;
   calls `watch_check_quiet` and `task_check_quiet` on the hourly
   firing (below) so a quiet watch or a quiet task is seen even when
   nothing else is being written meanwhile (P2-N211) — this node adds
   the capability and the tool, but the prompt call is the owner's own
   edit to make, since the service never writes the prompt's text;
   notifies the owner once per batch, naming what waits and what it
   did; and never passes `ownerInstruction` or answers the owner's own
   question (`decision_close` refuses an `ownerInstruction` alongside
   a `mayClose` close in any case — see "Extending `mayClose`" below).
   The prompt's text reaches the fired session labelled untrusted;
   correctness never depends on it (D121).
4. **Two triggers** on this one task: an API trigger (fired by the
   service on a general event) and an hourly Schedule trigger — the
   `quiet` watch condition's and the quiet-task condition's only
   evaluator, and the suppressed-event backstop. Record the task's
   `trig_` identifier.

### O2 — mint the token, store it, and turn the tier on

1. Generate the API trigger's bearer token once and store it in
   Secrets Manager under `agent/project-orchestrator/triager` — inside
   the `agent/project-orchestrator*` prefix the execution role can
   already read (`template.yaml`'s `ReadFireTokens` statement, shared
   with the fire tier's own tokens; no template change is needed):

   ```sh
   aws secretsmanager create-secret \
     --region "$AWS_REGION" \
     --name agent/project-orchestrator/triager \
     --secret-string "$TOKEN"
   ```

2. In the coordinating repository's `orchestration/orchestrator.json`,
   add the `triager` section beside `fire` and `watch`:

   ```json
   {
     "triager": {
       "enabled": true,
       "minIntervalMinutes": 60,
       "perDayCap": 48,
       "model": "claude-haiku-5-5",
       "trig": "<the trig_ identifier from O1>",
       "secret": "agent/project-orchestrator/triager",
       "quietMinutes": 45,
       "events": [
         "decision-opened",
         "second-failed-verification",
         "post-merge-check-failed",
         "fire-report",
         "stalled",
         "highlights-stale",
         "task-quiet"
       ],
       "mayClose": []
     }
   }
   ```

   `quietMinutes`, `events` and `mayClose` may be omitted for their own
   defaults (45; every event; nothing on `mayClose`). Set
   `enabled: true` only once the task and its token are in place —
   `src/triager/settings.ts` parses an absent or malformed section as
   disabled, never as a crash. The watch tier (`watch.enabled`) is a
   separate flag; both can be turned on independently, but
   `watch_check_quiet` finds nothing to fire while no watch is ever
   set, and `task-quiet` fires on the write path alone until the
   hourly prompt also calls `task_check_quiet` (O1.3).

### Extending `mayClose`

`mayClose` starts empty, widened only by the owner (plan, "The
owner's actions", O3). Today's one definable kind,
`fire-report-answered` (D334: "acknowledging a fire report whose
session did open a task"), authorizes closing a too-many-attempts
report with `acknowledge` once a fresh check of the journal shows one
of its own bare fires has since been matched to a task a session
opened. `decision_close` verifies this itself at close time — never
trusting a claim from whoever calls it — and refuses the close outright
if `ownerInstruction` is given alongside one that would otherwise
qualify (CLAUDE.md, "Delegated tasks"): a `mayClose` close carries no
owner's words, ever.

### When the triager does not fire

Reuses the fire tier's own failure modes one for one, read from
`orchestration/orchestrator.json`'s `triager` section and the
journal's `triager-fired` / `triager-429` / `triager-no-session` lines
instead of `fired` / `fire-429` / `fire-no-session`: a 429 with
`Retry-After` stops firing until it passes; a rotated token answers
401 until the new value lands under the same secret name; turning
`triager.enabled` off (or clearing `trig`/`secret`) stops it at the
coordinating repository's next write, no redeploy needed. Unlike the
fire tier, a suppressed general event opens no decision and is never a
bare attempt — the condition it names is simply still true next time,
so there is nothing here for the owner to acknowledge.

## Running cost

**Unmeasured.** No AWS Cost Explorer figure for this stack has been
recorded. Record the actual figure here after a full billing period
with the stack deployed (the plan's design sketch expects cents per
month at this volume). The Backlog entry "Record the stack's running
cost" carries the measurement.

### The held state's resources (node P2-N025, C4; criterion 20)

C4 (`docs/plans/p2-n025-service-state-store.md`,
`docs/specs/p2-n025-held-state.md`, "C4 — the held state") created
three new resources, all in `template.yaml`:

- `HeldStateTable` (`AWS::DynamoDB::Table`) — the version authority,
  one item per project.
- `HeldStateMirrorQueue` (`AWS::SQS::Queue`, FIFO) — one message per
  accepted version.
- `HeldStateMirrorDeadLetterQueue` (`AWS::SQS::Queue`, FIFO) —
  versions undelivered after five receives.

`PlanStateBucket` (`AWS::S3::Bucket`) predates C4: C3 (node P2-N135)
created it for the version marker; C4 adds the `state/` object prefix
and that prefix's own 30-day lifecycle rule to the same bucket (D243,
"the same bucket serves C3's version marker").

**Monthly cost, measured 2026-12-04.** `HELD_STATE=mirror` is live on
real traffic (D483), so every accepted write of every enlisted
project now takes the held-state path beside its git commit: one
`state-written` journal event is also one `PlanStateBucket` PutObject,
one `HeldStateTable` conditional update, and one
`HeldStateMirrorQueue` SendMessage, plus the mirror consumer's own
Lambda invocation and its one `HeldStateTable` read to verify the
record is already caught up (D483's "verify and skip" is the common
case, so this rarely becomes a second commit).

No AWS Cost Explorer figure was reachable from this session, for the
same reason the general figure above is still unmeasured. What
follows is computed from measured usage, not guessed (RU-019):

- **Write rate**: 1,131 `state-written` journal events, across every
  enlisted project, from 2026-12-01T23:57:51Z to 2026-12-04T23:44:22Z
  (majodali/project-orchestrator, `orchestration/journal/2026-12.jsonl`)
  — 378 a day, 11,345 at 30 days.
- **Payload size**: majodali/project-orchestrator's own
  `orchestration/state.json`, the dominant share of that traffic, is
  2,062,818 bytes today (its commit `17f876d`) — the figure this
  record puts beside the plan's own 812,564
  (`docs/plans/p2-n025-service-state-store.md`, "What is true today,
  measured"). Every held-state write stores one full copy of its
  project's state file, so pricing every write at this, the busiest
  project's size, overstates a write to a smaller enlisted project and
  understates nothing.
- **Unit prices**: AWS's published list prices for `us-west-2` (the
  region this stack deploys to, O1 above), read 2026-12-04, ignoring
  any free tier (so this overstates rather than understates): S3
  Standard storage $0.023/GB-month, PUT $0.005/1,000 requests;
  DynamoDB on-demand $1.25/million write request units, $0.25/million
  read request units; SQS FIFO $0.50/million requests.

| Resource                                                  | Basis                                                                                           | Monthly          |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------- |
| `PlanStateBucket`, `state/` objects (30-day lifecycle)    | ~23.4 GB held at any time (11,345 objects/month × 2,062,818 bytes, each expiring after 30 days) | $0.54            |
| `PlanStateBucket`, PUT requests                           | 11,345 PUTs                                                                                     | $0.06            |
| `HeldStateTable`                                          | 11,345 conditional writes + 11,345 verify reads                                                 | $0.02            |
| `HeldStateMirrorQueue` + `HeldStateMirrorDeadLetterQueue` | ~34,035 requests (send/receive/delete)                                                          | $0.02            |
| Mirror's extra Lambda invocations                         | 11,345 invocations, ~50ms each at 256MB                                                         | $0.01            |
| **Total**                                                 |                                                                                                 | **≈$0.64/month** |

Beside D243 — which approved this architecture and the spending it
is (D204), not a pre-set dollar ceiling — this is well inside what
D243 and D204 contemplated, and in line with the plan's own
expectation of "cents per month at this volume" above: almost all of
it is the state file's own size held for 30 days, not request volume.

**The owner's custom domain (node P2-N290), recorded whichever way it
falls (RU-019).** A regional API Gateway custom domain, a
DNS-validated ACM certificate, and one Route 53 alias record are each
free — AWS charges nothing for any of the three. The expected figure
is **$0.00/month**, against the one-time, pre-existing cost of the
hosted zone itself (which the owner already pays, with or without this
node, and which this node adds no record to beyond the one alias
above). Confirm against Cost Explorer after a full billing period with
the domain live, the same way the table above is itself an estimate
rather than a measured figure.

### Monthly cost of the killed-request read and its log group (node P2-N267)

**Measured 2026-12-08.** Criterion 4 asks what this node adds against
the stack's own $0.64/month above: the error and write-step lines'
own ingestion and storage (node P2-N266), the never-expiring
retention's standing share, and this node's own `FilterLogEvents`
reads. As above, no AWS Cost Explorer figure was reachable from this
session; what follows is computed from measured usage and AWS's own
published behaviour, not guessed (RU-019), each figure's source
named.

- **`FilterLogEvents` itself costs nothing metered.** AWS bills
  CloudWatch Logs for ingestion, storage and Logs Insights' own data
  scanned — never for a plain `FilterLogEvents` or `GetLogEvents`
  call (<https://aws.amazon.com/cloudwatch/pricing/>, read
  2026-12-08). This node's own read is `FilterLogEvents`, never Logs
  Insights (the plan's §3: "Logs Insights is deliberately unused"),
  so "the log reads" line of criterion 4 is **$0/month**, whichever
  way the rest falls.
- **Ingestion and storage, the figures this session could read.**
  $0.50/GB ingested, $0.03/GB-month stored: AWS's own published rate
  for CloudWatch Logs' standard ingestion and archival storage
  (<https://aws.amazon.com/cloudwatch/pricing/>, read 2026-12-08,
  quoted for US East (N. Virginia); this deployment is `us-west-2`,
  and this session could not confirm the two regions bill the same —
  named here rather than silently assumed).
- **Volume: the write-step and service-error lines, the measured
  floor.** 11,345 writes/month (the figure above, "Write rate"); node
  P2-N258's own steps (`read`, `commit`, and each best-effort
  post-commit check) put 4 to 6 `write-step` lines on an ordinary
  write, each the specification's §2 envelope — at most ten keys, most
  `null` — measured at 180 to 260 bytes as `JSON.stringify`ed.
  Call it 5 lines × 220 bytes = 1,100 bytes/write: **12.5 MB/month**.
  `service-error` lines are rarer — P2-N258's own note names six in
  one hour as the worst incident on record, not a monthly rate this
  session can cite — so they add nothing this estimate can put a
  number on beyond that same per-line size. This is a **floor**: the
  function's total invocation count (every read, not only a write) is
  higher and unmeasured from this session, so the true ingestion
  volume is higher than 12.5 MB/month, understating this line rather
  than overstating it, unlike the deliberately-overstating figures
  elsewhere in this document.
- **The never-expiring retention's standing share.** At 12.5 MB/month
  ingested and never expiring, month _n_ holds roughly 12.5×*n* MB.
  Twelve months in: 150 MB ≈ 0.15 GB × $0.03/GB-month ≈ **$0.0045/month**,
  rising by about $0.0004/month every month that passes with no
  retention period set — against $0.50/GB × 0.0125 GB ≈ **$0.006/month**
  for that same month's own ingestion. Both are small fractions of a
  cent next to the stack's own $0.64.

**Total, this node's own addition: on the order of a cent a month**,
dominated by ingestion (which existed once P2-N266 merged, not from
this node) rather than by anything P2-N267 itself adds — this node's
own marginal cost is the $0 `FilterLogEvents` line above. **Whichever
way it falls (RU-019): not worth the owner's console action yet.**
Declaring the log group to set a retention period would need a new
`logs:` statement on the deploy role and an operations-boundary change
(the plan's §3, "One finding") for a saving measured in thousandths of
a cent a month; revisit if ingestion grows by orders of magnitude, or
if the owner wants the group tidied regardless of its dollar cost.

**What `plan_read` at a `ref` means, under C4.** Git stays **the
record**: the durable, readable copy of the held state, no longer its
authority (D244). Rule 5 of the plan
(`docs/plans/p2-n025-service-state-store.md`) is explicit that no
git-only fallback is built (D014, not superseded) and that a `ref`
read stays a read of the record at the commit named — never a second
source of the plan's current truth, which the held state answers for.
`plan_read`'s own default (no `ref` given) reaches it through
`StateStore.read()`: under `HELD_STATE=on`, with a mirrored version
already taken, that bare read answers the held state's own current
content, with no GitHub call (P2-N195, criterion 9) — so a read right
after a write sees it even while its mirror is still pending; a `ref`
given stays a read of the record either way.

### Turning `HELD_STATE` to `on` (node P2-N025, C4; P2-N195, criterion 17)

`on` answers a write from the held state with no GitHub call in that
path, and mirrors the commit asynchronously (the queue consumer, this
same function on a second event source). Turning it on is refused
outright, for a project with no mirrored version yet, naming
`HeldStateNotMirroredError` — so the cutover can never open a window
in which neither copy is trustworthy:

1. Deploy with `HELD_STATE=mirror` first (if not already live — see
   "Monthly cost" above, measured while it was) and confirm at least
   one write has mirrored: `HeldStateTable`'s item for the project
   shows `mirroredVersion` at or past `version`.
2. Redeploy with `HELD_STATE=on`. Every write after that answers with
   no GitHub round trip; the first write after the redeploy still
   finds a mirrored version from step 1, so there is no gap.
3. To turn it back off, redeploy with `HELD_STATE=off` or `mirror`:
   `write` and a bare `read()` return to reading and committing
   through git exactly as they did before this node — no setting
   leaves a project mid-cutover.

A project's writes serialize to the mirror's own pace under `on`: the
write right after one that has not mirrored yet is refused
(`HeldStatePendingError`, P2-N193, criterion 13) rather than answered
against a stale assumption — expected under normal load, since the
mirror (one SQS message, one Lambda invocation) typically catches up
in well under a second.

## Troubleshooting

- **Every route, including `/health`, returns
  `{"message":"Internal Server Error"}` (API Gateway's own error body,
  not the app's)** — the function never initialized; check
  `aws logs tail /aws/lambda/<McpFunctionName>` for
  `Dynamic require of "..." is not supported`. This was the node
  P2-N010 rework outage — see "Why the bundle carries an esbuild
  banner" above. If the deployed function predates that fix, redeploy
  (Step 3) with the current `template.yaml`; if the error recurs after
  that, a newly added CommonJS dependency has reintroduced it and
  `test/lambdaBundle.test.ts` should already have failed locally before
  this was ever deployed.
- **`sam deploy` (locally or in CI) fails before ever touching a stack
  resource, with `... is not authorized to perform:
cloudformation:CreateChangeSet on resource:
arn:aws:cloudformation:<REGION>:aws:transform/Serverless-2016-10-31
because no identity-based policy allows the
cloudformation:CreateChangeSet action`** — the deploying principal's
  policy is missing `cloudformation:CreateChangeSet` on the
  `Serverless-2016-10-31` transform itself: a resource `template.yaml`'s
  `Transform:` line invokes but never declares, so a policy derived by
  reading `Resources:` alone will not include it. See
  [`docs/deploy-role-permissions.md`](deploy-role-permissions.md)'s
  `CloudFormationSamTransform` statement (and its K-011 note) for the
  fix and why this was missed the first time; apply that statement to
  the deploying principal's policy if it is not already there.
- **`/health` never answers** — check `sam deploy`'s output for stack
  failure events (`aws cloudformation describe-stack-events`); the
  most common cause is the `AuthTokenSecretName` (or, once Step 2 is
  wired in, `GithubAppPrivateKeySecretName`) parameter not matching
  the secret created for it exactly (CloudFormation resolves the
  dynamic reference at deploy time and fails the deploy, not the
  runtime call, if it cannot).
- **`/mcp` returns 500 `server_misconfigured`** — `MCP_AUTH_TOKEN` did
  not resolve into the Lambda's environment; re-check the secret name
  and that the deploying principal has `secretsmanager:GetSecretValue`
  on it (CloudFormation resolves the dynamic reference using the
  deploying principal's permissions, not the Lambda's execution role —
  the Lambda never calls Secrets Manager itself).
- **`plan_read` returns a tool error naming missing `GITHUB_APP_*`
  variables** — see Step 6's troubleshooting note above.
- **A write tool (`node_update` etc.) returns a tool error citing
  GitHub status 403 on `git/blobs`, `git/trees`, `git/commits` or the
  ref update** — the App's installation lacks `Contents: Read and
write` (Step 2): raise the permission on the App, approve it on the
  installation, and retry; nothing was committed.
- **A write tool reports that `main` moved since it was read** —
  the concurrency check (`src/planRegister/gitWriter.ts`): the store
  already re-read and retried once; a second conflict in a row means
  another writer is active. Call the tool again; nothing was
  committed.
- **A write tool reports `refused: the change would violate the
state's invariants`** — the state at `main` plus this change fails
  `plan-state check`; the message names each violation. Fix the
  change (or the state, in the coordinating repository) and retry;
  nothing was committed.
- **Local surface works, web surface does not** — this is O5, not a
  deploy defect; see Step 7.
- **`service_identity`'s `invokedQualifier` is neither `live` nor
  `preprod`** (node P2-N015) — the call was invoked through something
  other than the two aliases (`$LATEST` included). It should not be
  reachable from either the production endpoint (bound to `live`) or
  the preprod Function URL (bound to `preprod`); if you see this
  against `$ENDPOINT` or `$PREPROD_ENDPOINT` specifically, the
  template's alias binding has drifted from what is deployed (check
  `template.yaml`'s `McpIntegration`/`LiveInvokePermission` still
  target `LiveAlias`, and `PreprodFunctionUrl` still carries
  `Qualifier: preprod`).
- **The preprod Function URL's `/health` (or any route) returns 403,
  with an `x-amzn-ErrorType` response header and a Lambda
  function-URL-troubleshooting link in the body** (node P2-N016,
  T036, defect 1) — this is Lambda's own authorization layer refusing
  the request before it ever reaches the application; `src/httpApp.ts`
  never authenticates `/health`, and the app's own errors are plain
  JSON, not this shape. `scripts/smoke-test.sh`'s check 1/3 now prints
  this same header when it sees a 403, so a smoke-test failure log
  already carries the signature. Root cause: AWS's function-URL
  resource-based policy, for a `NONE`-auth URL created directly via
  CloudFormation (not the console or plain SAM sugar), needs **two**
  separate permission statements —
  `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` — and
  `template.yaml` originally granted only the first
  (`PreprodFunctionUrlInvokePermission`). Fixed by adding
  `PreprodFunctionUrlInvokeFunctionPermission`, granting
  `lambda:InvokeFunction` gated on the `lambda:InvokedViaFunctionUrl`
  condition key, matching AWS's own documented default policy for this
  auth type (see that resource's own comment in `template.yaml` for
  the citations and the verified property support). If this recurs
  after a `template.yaml` change, check both
  `PreprodFunctionUrlInvokePermission` and
  `PreprodFunctionUrlInvokeFunctionPermission` are still present and
  both still scoped to `!Ref PreprodAlias`.
- **`scripts/deploy.sh` refuses to deploy, printing `REFUSING TO
DEPLOY` and naming `live`'s current state** (node P2-N016, T036,
  defect 2) — this is the fail-closed guard working as designed, not a
  defect. Either `live` is still pinned to `$LATEST` on a stack that
  already exists (run the "One-time owner bootstrap" above, then
  retry), or `aws lambda get-alias --name live` itself failed (check
  AWS credentials/permissions and that the stack's `LiveAlias`
  resource actually exists — `aws cloudformation describe-stack-resources`
  — before retrying). Nothing was deployed in either case.

## Preview deployments (node P2-N073)

A second, preview-only stack, `project-orchestrator-service-preview`,
deploys one same-repository pull request's merge ref so it can be seen
running before it is merged — never production, and never with a
production secret (D151, bounded by four things: explicit dispatch
only, never a `pull_request` event; the workflow definition is always
`main`'s; same-repository pull requests only; and a preview-scoped
credential, below).

**The stable endpoint.** `project-orchestrator-service-preview`'s
`Endpoint` stack output, printed by `.github/workflows/preview.yml`'s
"Read stack outputs" step on every run. Last recorded
`https://atdn9hupl2.execute-api.us-west-2.amazonaws.com` (run 12, job
`141483297320`, 2026-11-29T20:29:12Z–20:30:24Z, recreating the stack
from nothing after teardown run 5 cleared it — see "Criterion 12,
proven in full" below). It changes every time the stack is deleted and
recreated, so a reader should treat this value as stale once a
teardown has run since; re-record it after the next one.

**Confirming criterion 7 (the API Gateway endpoint itself).**
`scripts/smoke-test.sh`, run against `PreprodEndpoint` (a Lambda
Function URL), never touches API Gateway routing at all — the fault
class node P2-N054 found (a route missing from `template.yaml` answers
API Gateway's own 404, not the application's) would pass that check
silently. `preview.yml`'s own "Confirm the preview's own API Gateway
endpoint" step (`scripts/preview-endpoint-check.sh`), run after `live`
is promoted, calls `Endpoint` itself: `GET /health` (200) and
`POST /mcp/<owner>/<repo>` (`service_identity`, checked against the
commit this run deployed). This step did not exist for runs 1 to 8, and
the workflow definition that runs is always `main`'s (criterion 1), so
no dispatch can run it before this pull request merges.

**Criterion 7, proven directly ahead of the merge (2026-11-29).** Run 11
(`workflow_dispatch`, 19:03Z) deployed this pull request's merge ref
(`refs/pull/69/merge`, commit `65e20a6e3c624e5bf06759b8ef98deda1480cddf`
— confirmed against `git ls-remote` at the time) to the existing stack.
With `PREVIEW_MCP_AUTH_TOKEN` (O-prev-7), a session then called
`Endpoint` itself, the same two checks `scripts/preview-endpoint-check.sh`
runs: `GET /health` → 200, and `POST /mcp/majodali/orchestrator-preview`
(`service_identity`) → `{"commit": "65e20a6e3c624e5bf06759b8ef98deda1480cddf",
"project": "majodali/orchestrator-preview", ...}`, matching the deployed
merge-ref commit exactly. Pull request #69 merged this behaviour onto
`main` on 2026-11-29 at 20:51Z; the step's own first dispatch is below.

**The endpoint-check step, run for real and fixed (2026-11-29).** Preview
deploy run 13 (`workflow_dispatch`, 21:03Z) was this step's first run
against `main`'s own workflow definition — dispatched against the
still-open pull request #71 (node P2-N073's preview-gate fix). It failed
at "Confirm the preview's own API Gateway endpoint" with
`./scripts/preview-endpoint-check.sh: line 44: BASE_URL: unbound
variable` — not the logic it checks, but a quote-matching fault in that
line's `: "${ENDPOINT:?Set ENDPOINT to the stack's API Gateway base URL.}"`:
the unescaped apostrophe in "the stack's" made bash's scan for a closing
`'` swallow the real `BASE_URL` assignment as inert quoted text.
Pull request #71's fix (commit `16e1018`, 21:11Z) rewords the message to
drop the apostrophe and adds `test/previewEndpointCheck.test.ts`'s
regression coverage. Preview deploy run 14 (`workflow_dispatch`, 21:13Z,
the same pull request #71, now with the fix) passed all fourteen named
steps, "Confirm the preview's own API Gateway endpoint" included:
`GET /health` → 200 and `POST /mcp/majodali/orchestrator-preview`
(`service_identity`) → the deployed commit, both read through the API
Gateway endpoint itself rather than the Function URL.

**Criteria 8 and 9, proven by run 8 (2026-11-29, pull request #69).**
Run 8's first attempt created the stack from nothing (`live` started at
`$LATEST`'s one-time exception in `scripts/deploy.sh`'s read-back,
criterion 8's publish/smoke-test/promote sequence, in order); its
second attempt (this one) deployed again onto that same existing
stack — `scripts/deploy.sh` printed `live is currently at
FunctionVersion=1`, read back rather than `$LATEST`, so the
`$LATEST`-refusal branch never ran, and the deploy, smoke test and
promotion all succeeded again (criterion 9).

**How a preview is started.** Dispatch `.github/workflows/preview.yml`
(Actions tab → **Preview deploy** → **Run workflow**, or
`gh workflow run preview.yml -f pull_request_number=<N>`) with the pull
request's number. The run refuses, naming the head repository, if the
pull request is not from `majodali/project-orchestrator-service` itself
— a fork is never deployed — and refuses, naming its state, if the pull
request is not open (`scripts/preview-gate-check.sh`,
`test/previewGateCheck.test.ts`). The same workflow also runs once a day
on a schedule, redeploying `main` rather than a pull request, so the
stack never drifts far from `main` between pull-request previews.

GitHub dispatches `workflow_dispatch` (and runs `schedule`) only from a
workflow file as it stands on the repository's default branch — never
from a pull request's own copy of it. So `.github/workflows/preview.yml`
and `.github/workflows/preview-teardown.yml` must already be on `main`
before the first preview run, including the run that proves criteria 7
to 12 and 14 of node P2-N073. The owner merges the pull request that
adds them by hand, as on P2-N055 (D154); that merge deploys production,
but changes only workflow and documentation files. Any fix the first
runs find goes into a second pull request, on a new branch.

**A workflow change cannot be previewed.** `.github/workflows/preview.yml`
and `.github/workflows/preview-teardown.yml` run only as they stand on
`main` — never a pull request's own copy of them (the paragraph above).
So a pull request that changes one of these files, or a script they run
before checking anything else out, cannot prove its own change by
dispatching a preview on itself: the dispatch still runs the _old_
workflow. Pull request #71 moved the preview gate into
`scripts/preview-gate-check.sh`, which `preview.yml` ran before any
checkout step existed in the workflow; every dispatch after #71 merged
(including the scheduled one, node P2-N099) failed immediately with
`./scripts/preview-gate-check.sh: No such file or directory`, because
there was nothing on disk yet for that script to be. Node P2-N099 adds
the missing checkout. For a workflow or gate-script change, the first
real test is never a dispatch against the pull request that makes it:
it is the first dispatch against a later, unrelated open pull request,
or the next scheduled run, once the change is on `main`.

**A new smoke-test setting.** A pull request that makes
`scripts/smoke-test.sh` require a new environment variable needs no
change to `preview.yml` itself: `scripts/preview-smoke-env.sh` reads
the required-variable list out of the _deployed ref's own_ copy of
`smoke-test.sh`, before the smoke test runs. Each name other than
`SERVICE_URL` and `AWS_REGION`, which the workflow already computes,
is set from the repository variable of the same name prefixed
`PREVIEW_` (node P2-N207) — so the owner adds only that repository
variable, and the pull request's own preview run passes unchanged.

**A first creation that fails.** If the stack's first `CreateStack`
fails partway — a policy that does not yet match the role's actual
resource names is one way this happens — CloudFormation's rollback can
itself fail to delete what it half-created (most often the function's
own execution role), leaving the stack in `ROLLBACK_FAILED` or
`ROLLBACK_COMPLETE`. A `CreateStack` does not retry onto a stack in
either state. Dispatch `.github/workflows/preview-teardown.yml` to
clear it before the next `preview.yml` run.

Dispatching `preview.yml` against a pull request number is also only
useful while that pull request stays open: GitHub deletes a pull
request's `refs/pull/<n>/merge` ref once it is merged or closed. Run 3
(2026-11-28, against an already-merged #68) hit this before the gate
step checked for it, and failed at checkout with "couldn't find remote
ref" before any AWS credential was touched. The gate step now reads the
pull request's own state first and refuses a merged or otherwise
non-open one, naming its state, before checkout
(`scripts/preview-gate-check.sh`). Dispatch against a pull request that
is still open.

**What it serves.** Only the fixture project
`majodali/orchestrator-preview` (D150) — never
`majodali/project-orchestrator`'s real plan, so a preview run that
exercises a write tool cannot touch the real plan or P2-N051's
measurements. It runs with its own GitHub App (O-prev-1), its own
bearer and view tokens (O-prev-3), and a deploy role scoped to its own
stack and resource names (O-prev-4,
[`docs/deploy-role-permissions-preview.md`](deploy-role-permissions-preview.md)).

**How it is torn down.** Dispatch
`.github/workflows/preview-teardown.yml`. It deletes
`project-orchestrator-service-preview` and nothing else — not the
production stack, not the shared SAM-managed artifact stack both
deploys use. Before dispatching it, set the repository variable
`PREVIEW_SCHEDULE_ENABLED` to `false` (Settings → Secrets and variables
→ Actions → Variables); otherwise the next day's scheduled run in
`preview.yml` recreates the stack, with a new endpoint, before you are
ready for one. Set `PREVIEW_SCHEDULE_ENABLED` back to `true` when you
want the preview back — the next scheduled run, or a manual dispatch of
`preview.yml` with a pull request number, recreates it. A delete and a
recreate changes the HTTP API's id and so `Endpoint` (F3): re-record
the stable endpoint above once it has.

(`PREVIEW_SCHEDULE_ENABLED` is this switch's own name, distinct from
`PREVIEW_DEPLOYS` — node P2-N074's setting, the comma-separated list of
previews the service itself dispatches at `task_open` of a `verify`
step. The two are not interchangeable.)

**Proving the held state's mirror on this fixture (node P2-N195,
criterion 5).** `preview.yml`'s own `Deploy` step reads the repository
variable `PREVIEW_HELD_STATE` and passes it to `scripts/deploy.sh` as
`HELD_STATE`, the same name production's `deploy.yml` would use once
its own cutover happens — unset leaves `template.yaml`'s own `off`
default untouched, the behaviour before this node. To exercise the
mirror worker's commit path against `majodali/orchestrator-preview`:
set `PREVIEW_HELD_STATE` to `mirror` (Settings → Secrets and variables
→ Actions → Variables), dispatch `preview.yml`, make one write against
the fixture project, and record the mirror's resulting commit and
version on node P2-N195. Set it back to unset, or to `off`, once
recorded — production's own `deploy.yml` sets no `HELD_STATE` at all
until the cutover this node gates reaches the owner's own approval.

**Dispatching a preview from the service (node P2-N074).** At
`task_open` of a `verify` step, when the verified node's repository
has a preview configured and that node carries a pull request, the
service itself calls `workflow_dispatch` on that pull request's
number — no person, and no `verify` step, needs to run "How a preview
is started" above by hand for a repository this covers.
`src/previewDeploys.ts` reads this from one environment variable,
`PREVIEW_DEPLOYS` — a comma-separated list of
`<owner>/<repo>|<workflow file>|<endpoint>`, one item per repository;
a malformed or duplicate item is refused, naming what was required and
what was found (RU-013), and never fails the claim itself: the
`task_open` answer names the refusal, or a failed dispatch, with the
manual dispatch above as the fallback, since the claim has already
committed. No code in `src/` branches on a repository or project name
for this (D067) — everything repository-shaped comes from
`PREVIEW_DEPLOYS` itself. `workflow_dispatch` answers no run
identifier, so the `task_open` answer names the workflow's own run
list instead and says the run takes a moment to appear there; the
service does not poll for it. Only `task_open` ever dispatches —
reading the offered work with `task_next` cannot start a deployment.

**A reading, and `preview_read` (node P2-N127).** A `PREVIEW_DEPLOYS`
item may carry a fourth and fifth field as a pair,
`|<token secret>|<project path>` — the preview's own bearer-token
secret name and the `<owner>/<repo>` it serves — so the service can
answer a reading: `GET /health`, the commit `service_identity`
answers, the pull request's expected commit (`merge_commit_sha`), and
whether the two agree. `preview_read` answers one for a reviewer, for
a check node whose `verify` task the calling session holds open; a
verify claim's own `preview[]` entry carries one too, with no named
call. A three-field item has no reading configured, exactly as
before this node (criterion 9). The token is read at run time from
Secrets Manager, the same way the fire check's own token is
(`src/fire/secrets.ts`), through the function's execution role's
`ReadPreviewToken` statement (template.yaml) — scoped to the
secret-name prefix `project-orchestrator-service-preview/`, nothing
beyond the preview deployment's own secrets. **A preview token
secret's name must start with that prefix**, or the function's
execution role cannot read it and every reading answers that the
secret read was denied; O-prev-3's own secret,
`project-orchestrator-service-preview/mcp-auth-token`, already does.
This needs no change to `docs/deploy-role-permissions.md`: the inline
policy is written by CloudFormation's own `iam:PutRolePolicy` call, as
`ReadFireTokens` already is.

This deployment's own one item, once O-prev-6 below sets it:

```
majodali/project-orchestrator-service|.github/workflows/preview.yml|https://atdn9hupl2.execute-api.us-west-2.amazonaws.com
```

(the endpoint is "The stable endpoint" recorded above; re-set this
variable's value after a teardown and recreate changes it, the same
as that section says to re-record it).

**The App permission the dispatch needs (D152).** The GitHub App this
deployment's own `GITHUB_APP_ID` names — the one `plan_read` and the
write tools already use, Step 2 above — needs `Actions: Read and
write` on `majodali/project-orchestrator-service` in addition to the
`Contents` and `Pull requests` permissions Step 2 already grants it.
Add it from that App's settings page, **Permissions & events** →
**Repository permissions** → **Actions**. No log line and no refusal
message this node's code writes ever carries a token (criterion 8) —
only the dispatch call itself, over HTTPS, ever sees the App's
installation token.

**A node's own custom tools (P6-N007) need no further grant.** The
three tool points — before an execute close, at verification, after
the merge — dispatch a workflow the same way, through the same App
and the same `Actions: Read and write` permission above; no new
owner action this section's O-prev-6 does not already cover.

**O-prev-6 — the owner action this node cannot finish without
(D152).** Grant the production App `Actions: Read and write` on
`majodali/project-orchestrator-service` as above, and set the
repository variable `PREVIEW_DEPLOYS` (O8's table above) to this
deployment's one item, also given above. It comes after child B's
first run, which is what printed the endpoint that item carries.

**Criteria 10 and 11, both now proven.** Needed something no session
held on its own — the owner's production AWS access, and O-prev-7 —
and both are now recorded:

- **Criterion 10 — production untouched.** The commit half
  (`service_identity` at the production endpoint, read with the
  owner's own `.mcp.json` token, never a preview credential): recorded
  2026-11-29, around run 8, `75d44c7602074ebb8b4bc12d6617c2efd4d7e35d`
  throughout, `live`. The `FunctionVersion` half needs
  `aws lambda get-alias` against the **production** function
  (`project-orchestrator-service-McpFunction-okheZMAUDwTH`, region
  us-west-2) — the preview deploy role is deliberately scoped away
  from every production resource (D149, D151), so this is never a
  session's own credential. The owner read it by hand immediately
  before and after run 9 (2026-11-29T07:23Z, pull request #69):
  `FunctionVersion` **59** before, **59** after.
- **Criterion 11, second half — a write exercises the fixture only.**
  O-prev-7 (`PREVIEW_MCP_AUTH_TOKEN`) is now provisioned to the session
  that resumes this node's execute step. With it, a session called
  `Endpoint`'s `/mcp/majodali/orchestrator-preview` and exercised
  `task_open` then `task_close` against `P1-N002` ("Fixture leaf for a
  write", the fixture's own node for exactly this check), landing two
  commits on `majodali/orchestrator-preview`'s `main`
  (`bce48f968937b6bbc9f29dc0f8cdba6043f6eb7c`, then
  `b8b0d727500edccf8ca57a73d9d7a240d3f89990`). Across that same window,
  `majodali/project-orchestrator`'s `orchestration/state.json` stayed
  at commit `82d6e632301215e723355a4a9077f740843b86cd` (2026-11-29
  20:14:43Z) — unchanged before and after, read directly from that
  repository's default branch, not through the preview.

**Criterion 12, proven in full (2026-11-29).** The teardown-and-recreate
half, the only part still open after the readings above:

- Preview teardown run 5 (run id `46306483807`), dispatched by the
  owner, passed: 20:26:07Z–20:26:52Z, clearing the stack.
- Preview deploy run 12 (run id `46306610376`, job `141483297320`), a
  fresh dispatch against open pull request #69, passed:
  20:27:32Z–20:30:24Z, all thirteen steps, recreating the stack from
  nothing. Its "Read stack outputs" step printed the new `Endpoint`,
  recorded above, in place of the one the teardown retired.
- Production, read without any preview credential about five minutes
  after the teardown finished (no reading was taken between the
  teardown and the recreate): `GET /health` → 200, `service_identity`
  → commit `75d44c7602074ebb8b4bc12d6617c2efd4d7e35d` on `live` — the
  same commit as before the teardown (recorded above, around run 8).
- The daily half was already shown by run 10, the scheduled run of
  2026-11-29T15:41Z, which redeployed `main` onto the existing stack
  and passed.

**O-prev-1 to O-prev-5** are the five owner actions this feature cannot
finish without; each is also named, verbatim, in node P2-N073's own
note.

- **O-prev-1 — the second GitHub App (D151).** A new App owned by
  `majodali`, repository permissions **Contents: Read and write** and
  **Pull requests: Read and write**, installed on
  `majodali/orchestrator-preview` and nothing else. Record its numeric
  App ID (not secret) and generate a private key, the same mechanics as
  Step 2 above. It never holds `Actions`.
- **O-prev-2 — the fixture repository (D150).**
  `majodali/orchestrator-preview`, with its own
  `orchestration/state.json`, O-prev-1's App installed on it. New to
  the project, so it is the owner's (RU-016).
- **O-prev-3 — the three preview secrets**, in the production stack's
  region, under exactly the names
  `project-orchestrator-service-preview/mcp-auth-token`,
  `project-orchestrator-service-preview/github-app-private-key` and
  `project-orchestrator-service-preview/view-token` — the same
  mechanics as Steps 1, 2 and O-view-1 above, with a freshly minted
  bearer token, O-prev-1's PEM private key, and a freshly minted view
  token. Never a production value, and never pasted anywhere else.
- **O-prev-4 — the preview deploy role**,
  `project-orchestrator-service-preview-deploy`, with
  [`docs/deploy-role-permissions-preview.md`](deploy-role-permissions-preview.md)'s
  policy and trust policy. Record its ARN.
- **O-prev-5 — the `preview` GitHub Environment** on
  `majodali/project-orchestrator-service` (Settings → Environments →
  **New environment** → name it `preview`), with these environment
  variables (Settings within the Environment, not the repository's own
  Variables tab) — none a secret value and none permitted to begin
  `GITHUB_` (see "Where `GITHUB_` may and may not appear" above, which
  applies here too):

  | Environment variable name                            | Value                                                                    |
  | ---------------------------------------------------- | ------------------------------------------------------------------------ |
  | `AWS_PREVIEW_DEPLOY_ROLE_ARN`                        | O-prev-4's role ARN                                                      |
  | `PREVIEW_STACK_NAME`                                 | `project-orchestrator-service-preview`                                   |
  | `PREVIEW_AUTH_TOKEN_SECRET_NAME`                     | `project-orchestrator-service-preview/mcp-auth-token` (O-prev-3)         |
  | `PREVIEW_SERVICE_GITHUB_APP_ID`                      | O-prev-1's App ID                                                        |
  | `PREVIEW_SERVICE_GITHUB_APP_PRIVATE_KEY_SECRET_NAME` | `project-orchestrator-service-preview/github-app-private-key` (O-prev-3) |
  | `PREVIEW_VIEW_TOKEN_SECRET_NAME`                     | `project-orchestrator-service-preview/view-token` (O-prev-3)             |
  | `PREVIEW_MCP_PROJECTS`                               | `majodali/orchestrator-preview` (D150) — nothing else                    |

  `PREVIEW_STACK_NAME` is provisioned here but read by neither
  `.github/workflows/preview.yml` nor `.github/workflows/preview-teardown.yml`
  (D195): both set the stack's name,
  `project-orchestrator-service-preview`, as a literal in their own
  workflow `env:` block instead. Both stand, as D195 chose; nothing else
  about it changes.

  `AWS_REGION` is not repeated here: `.github/workflows/preview.yml`
  reads the same repository variable production's workflows do (O8) —
  there is one AWS account and region for both stacks.

**Criteria 7 to 12 and 14, all now proven by a real run.** Every
criterion of node P2-N073 that needed one has it recorded above. The
automated "Confirm the preview's own API Gateway endpoint" step
(`scripts/preview-endpoint-check.sh`), added by pull request #69, could
not be exercised by any dispatch before that pull request was on `main`
(criterion 1, "the definition that runs is `main`'s": `workflow_dispatch`
and `schedule` only ever run the workflow file as it stands there) —
runs 13 and 14 above, the first two dispatches after the merge, are that
proof, the second once pull request #71's fix was in. Criterion 14 (no
secret value anywhere) is a standing check on every run's log and every
document change, not a one-time proof; nothing recorded in this section
is a secret value.

## Pull-request checks (branch protection, O10)

`.github/workflows/checks.yml` (node P2-N014, child B of node P2-N012,
the deploy-from-CI-on-merge node) runs independent checks on every
pull request. The workflow triggers on the plain pull-request event
only, declares `permissions: contents: read` at the workflow level
with no job-level override, and requests no OIDC token permission
anywhere in the file — no job in it can assume the deploy role
(criterion G1). The deploy credentials and the merge-triggered deploy
workflow live in a separate file (child D), by design.

Make each of these six checks required in this repository's branch
protection rule for `main` (**Settings → Branches → Branch protection
rules → main → Require status checks to pass before merging**), so
O10 is a selection from this exact list rather than a guess:

- `Build`
- `Lint`
- `Test`
- `SAM validate --lint`
- `Format`
- `Browser checks`

These are the workflow's job `name:` values verbatim
(`.github/workflows/checks.yml`), which is what GitHub's branch
protection check-name picker shows once the workflow has run at least
once against this repository — GitHub does not offer a check name to
require until it has produced one real run.

`Format` is new (P2-N115): the owner adds it to the required list
above once a workflow run that carries it has completed against this
repository. The node does not wait for that action.

`Browser checks` is new (P5-N031): a hand-run browser check — a real
behaviour of the view that only runs in a browser, so `npm test`'s
fakes never execute it — is any file directly in `src/view/preview/`
whose name ends in `Check.ts` (today `ownerActionsCheck.ts`,
`selfUpdateCheck.ts` and `dependencyHighlightCheck.ts`). The job runs
every one of them, each against the view served from its own
in-memory fixture, through `npm run view:browser-checks`
(`src/view/preview/runBrowserChecks.ts`); a new check named this way
runs with no change to the workflow or to that script, and needs no
edit to `test/browserChecksWorkflow.test.ts` either, which reads the
same folder for its expected list instead of naming checks by hand
(node P5-N039). As with
`Format`, the owner adds this job to the required list above only
once every open pull request carries it — `Format`'s own addition on
2026-12-01 held two open pull requests whose commits predated the job,
because GitHub waited for a check no run on those commits could ever
produce. The job installs Playwright's Chromium, caching it (and its
system packages) by `actions/cache`, keyed on `package-lock.json`, so
a cache hit avoids the browser download; see the node for its measured
time.

**Not yet proven:** the workflow has not yet run on GitHub (it exists
only on a not-yet-opened pull request as of this writing), so the
exact display strings above are the job names as declared, not yet
confirmed against a live Checks tab. Confirm by opening the first pull
request that carries this workflow, waiting for the four checks to
appear, and cross-checking their names against this list before
ticking them in branch protection.

## Checks on every push to main (node P2-N205)

Each pull request's checks (Build, Lint, Test, Format, Browser checks)
pass alone, but did not run again once two pull requests merged
together: on 2026-12-03,
majodali/project-orchestrator-service#123 and #139 each merged clean,
and `main` did not compile from commit `4ef313f` at 23:20Z until
`eed3469` at 23:55Z, unseen, because `.github/workflows/checks.yml`
runs on a pull request only.

`.github/workflows/main-checks.yml` runs the same five jobs again, on
every `push` to `main`, under the same `permissions: contents: read`
and no OIDC token, so it cannot deploy. It is a separate file from
`.github/workflows/deploy.yml`, which alone holds the OIDC permission
and the deploy credentials; both trigger on the same `push` event but
share no `concurrency` group, so GitHub Actions runs them as two
independent workflow runs and this file never delays `deploy.yml`'s
own run. `SAM validate --lint` is not repeated here: it checks
`template.yaml` against the pull request's own content, which a push
to `main` does not change again.

**How a failure is reported.** This workflow raises nothing itself.
Each of its jobs becomes an ordinary check run on the commit `push`
fired for — the same commit the service's own merge produced, when the
push is that merge. The merge watch
(`src/fire/mergeWatch.ts`, node P2-N080 of the coordinating
repository) already reads every check run on a commit the service
merged, through `GET /repos/{owner}/{repo}/commits/{sha}/check-runs`,
and already opens one decision on the node that merge completed when
any of them fails, naming the repository, the commit and each failing
check by name. That decision is the "post-merge check" the owner
already sees on the view's landing page and the node's own page
(`src/view/mergeWatchFailures.ts`); this node adds no second channel.

**Why a second failure of the same cause is not raised again.** A
merge watch opens once per merge commit and closes once, however many
times it is read (P2-N080's criterion 10: "at most one decision per
watch"). The jobs this file adds do not change that: they widen what
the single read of a commit's check runs can find failing, they do
not add a second read or a second watch. A `main` that stays broken
across several merges opens one decision per merge commit, which is
one per new cause (a new commit, built from whatever was merged into
it), not a repeat of the same one.

**Branch protection is unaffected.** These jobs run on `push`, not on
`pull_request`, so GitHub never offers them in the branch-protection
check-name picker and the six required checks above are unchanged.
Job names are reused verbatim (`Build`, `Lint`, `Format`, `Test`,
`Browser checks`) because they coexist on different commits: this
workflow never runs on a pull request's head commit, and
`checks.yml` never runs on a push.

**Whether the service should merge only against a current `main`**
(GitHub's "require branches to be up to date", or a merge queue) is
not decided or built here; it is an open question for the owner,
asked at this node's close.

## Operations on AWS from source control: owner action O11 (node P2-N223, C1a)

From this node on, the two deploy roles' documents are no longer
pasted from `docs/deploy-role-permissions.md` and
`docs/deploy-role-permissions-preview.md` by hand: they are the four
JSON files under `ops/iam/` (see those two pages' own O7 notes), and
`.github/workflows/ops-apply.yml` applies them on every merge to
`main` that touches `ops/**`, after the owner approves the
`operations` environment below. **Nothing is applied by this node** —
C1a only adds the files and the workflow; C1b is the first real apply,
and it needs everything in this section to exist first. Do O11 in one
sitting, in the order given: the roles need the boundary policy to
exist before they can be scoped to it, and the workflow needs the
roles and the environment to exist before it can run at all.

### Why the operations roles are not named like a deploy role

The production deploy role's own `IamExecutionRoleManagement`
statement (`docs/deploy-role-permissions.md`) grants `iam:CreateRole`,
`iam:PutRolePolicy`, `iam:DeleteRole` and `iam:DeleteRolePolicy` on
`arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-*`. A role
named `project-orchestrator-service-ops` or
`project-orchestrator-service-ops-read` would match that wildcard, so
any merged change that triggers an ordinary deploy — most merges, with
no owner approval — could rewrite or delete the role that is supposed
to be the only thing allowed to rewrite the deploy roles. The two
operations roles are named `ops-project-orchestrator-service` and
`ops-read-project-orchestrator-service` instead, deliberately outside
that prefix, so the deploy roles' own `iam:` reach never includes them
(P2-N223 specification, finding 1).

### a. Create the boundary policy

1. AWS console → **IAM** → **Policies** → **Create policy** → **JSON**
   tab.
2. Paste the policy below, with your account ID substituted for every
   `<ACCOUNT_ID>` (this policy carries no `<REGION>` placeholder — none
   of its actions are regional).
3. **Next** → name it `ops-project-orchestrator-service-boundary` →
   **Create policy**.

<!-- ops/iam/operations-boundary.policy.json begin -->

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CloudFormationActionsBothDeployPoliciesCarry",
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
        "cloudformation:DeleteChangeSet",
        "cloudformation:GetTemplateSummary"
      ],
      "Resource": "*"
    },
    {
      "Sid": "S3ActionsBothDeployPoliciesCarry",
      "Effect": "Allow",
      "Action": [
        "s3:CreateBucket",
        "s3:DeleteBucket",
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
        "s3:PutLifecycleConfiguration",
        "s3:GetLifecycleConfiguration",
        "s3:ListBucket",
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject"
      ],
      "Resource": "*"
    },
    {
      "Sid": "LambdaActionsBothDeployPoliciesCarry",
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
        "lambda:DeleteFunctionUrlConfig",
        "lambda:CreateEventSourceMapping",
        "lambda:GetEventSourceMapping",
        "lambda:UpdateEventSourceMapping",
        "lambda:DeleteEventSourceMapping"
      ],
      "Resource": "*"
    },
    {
      "Sid": "DynamoDbActionsBothDeployPoliciesCarry",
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
      "Resource": "*"
    },
    {
      "Sid": "SqsActionsBothDeployPoliciesCarry",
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
      "Resource": "*"
    },
    {
      "Sid": "ApiGatewayActionsBothDeployPoliciesCarry",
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
      "Sid": "SecretsManagerActionBothDeployPoliciesCarry",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "*"
    },
    {
      "Sid": "IamActionsScopedToTheServicesOwnRolePrefix",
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
        "iam:UntagRole",
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:ListAttachedRolePolicies",
        "iam:PassRole",
        "iam:UpdateAssumeRolePolicy"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-*"
    },
    {
      "Sid": "DenyBoundaryChangesEverywhere",
      "Effect": "Deny",
      "Action": [
        "iam:PutRolePermissionsBoundary",
        "iam:DeleteRolePermissionsBoundary"
      ],
      "Resource": "*"
    },
    {
      "Sid": "DenyBoundaryPolicyVersionAndDeletionChanges",
      "Effect": "Deny",
      "Action": [
        "iam:CreatePolicyVersion",
        "iam:DeletePolicyVersion",
        "iam:SetDefaultPolicyVersion",
        "iam:DeletePolicy"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:policy/ops-project-orchestrator-service-boundary"
    },
    {
      "Sid": "DenyAssumeRole",
      "Effect": "Deny",
      "Action": "sts:AssumeRole",
      "Resource": "*"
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
      "Resource": "arn:aws:route53:::hostedzone/Z04175281CT9DYM7Y5IRL",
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
        "arn:aws:route53:::hostedzone/Z04175281CT9DYM7Y5IRL",
        "arn:aws:route53:::change/*"
      ]
    }
  ]
}
```

<!-- ops/iam/operations-boundary.policy.json end -->

**Verify:** IAM → Policies → search `ops-project-orchestrator-service-boundary`
→ open it → **Permissions** tab shows the eleven statements above.

### b. Create the operations role (apply)

1. IAM → Roles → **Create role** → **Custom trust policy** → paste
   the JSON below (account ID substituted) → **Next**.

<!-- ops/iam/operations-role.trust.json begin -->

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
          "token.actions.githubusercontent.com:sub": "repo:majodali@576567/project-orchestrator-service@1347863895:environment:operations"
        }
      }
    }
  ]
}
```

<!-- ops/iam/operations-role.trust.json end -->

2. **Add permissions**: skip — attach nothing here, the inline policy
   goes on after the role exists → **Next**.
3. Name it `ops-project-orchestrator-service`. Under **Set permissions
   boundary**, choose **Use a permissions boundary** →
   `ops-project-orchestrator-service-boundary` (from (a)) → **Create
   role**.
4. Open the new role → **Permissions** tab → **Add permissions** →
   **Create inline policy** → **JSON** tab → paste the policy below →
   **Next** → name the policy
   `ops-project-orchestrator-service-permissions` (`ops/iam/manifest.json`'s
   `policyName` for this role — `scripts/ops-apply.sh` writes under this
   exact name, and its `plan` step fails if any other inline policy
   name is ever found beside it) → **Create policy**.

<!-- ops/iam/operations-role.policy.json begin -->

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ApplyTheTwoDeployRoleDocuments",
      "Effect": "Allow",
      "Action": [
        "iam:PutRolePolicy",
        "iam:UpdateAssumeRolePolicy",
        "iam:GetRole",
        "iam:GetRolePolicy"
      ],
      "Resource": [
        "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-deploy",
        "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-preview-deploy"
      ]
    },
    {
      "Sid": "DenyBoundaryChangeOnTheDeployRoles",
      "Effect": "Deny",
      "Action": [
        "iam:PutRolePermissionsBoundary",
        "iam:DeleteRolePermissionsBoundary"
      ],
      "Resource": [
        "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-deploy",
        "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-preview-deploy"
      ]
    },
    {
      "Sid": "DenyEveryIamActionOnItselfAndTheReadRole",
      "Effect": "Deny",
      "Action": "iam:*",
      "Resource": [
        "arn:aws:iam::<ACCOUNT_ID>:role/ops-project-orchestrator-service",
        "arn:aws:iam::<ACCOUNT_ID>:role/ops-read-project-orchestrator-service"
      ]
    },
    {
      "Sid": "DenyBoundaryPolicyVersionAndDeletionChanges",
      "Effect": "Deny",
      "Action": [
        "iam:CreatePolicyVersion",
        "iam:DeletePolicyVersion",
        "iam:SetDefaultPolicyVersion",
        "iam:DeletePolicy"
      ],
      "Resource": "arn:aws:iam::<ACCOUNT_ID>:policy/ops-project-orchestrator-service-boundary"
    }
  ]
}
```

<!-- ops/iam/operations-role.policy.json end -->

**Verify:** the role's **Permissions** tab shows the inline policy
above and, under **Permissions boundary**, `ops-project-orchestrator-service-boundary`.

### c. Create the operations read role (plan)

The same four steps as (b), with the read role's own trust and
permissions documents, so a `plan` job on any push to `main` — before
the owner's approval, so before any `environment: operations` claim
exists — can still read the two roles:

<!-- ops/iam/operations-read-role.trust.json begin -->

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

<!-- ops/iam/operations-read-role.trust.json end -->

Name the role `ops-read-project-orchestrator-service`, give it the
same boundary (`ops-project-orchestrator-service-boundary`), and its
own inline policy, named `ops-read-project-orchestrator-service-permissions`:

<!-- ops/iam/operations-read-role.policy.json begin -->

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadTheTwoDeployRoleDocuments",
      "Effect": "Allow",
      "Action": ["iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies"],
      "Resource": [
        "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-deploy",
        "arn:aws:iam::<ACCOUNT_ID>:role/project-orchestrator-service-preview-deploy"
      ]
    }
  ]
}
```

<!-- ops/iam/operations-read-role.policy.json end -->

**Verify:** the read role's **Permissions** tab shows this one inline
policy, and the same boundary as the apply role.

### Both roles' actions, cited to IAM's actions table

As `docs/deploy-role-permissions.md` and
`docs/deploy-role-permissions-preview.md` cite theirs (their
"Statement by statement" sections), every `iam:` action the two
policies above grant or deny, by its own entry in the AWS Service
Authorization Reference's IAM actions table
(<https://docs.aws.amazon.com/service-authorization/latest/reference/list_identityandaccessmanagement.html>):

- **`ApplyTheTwoDeployRoleDocuments`** (`operations-role.policy.json`)
  — `PutRolePolicy`, `UpdateAssumeRolePolicy`, `GetRole` and
  `GetRolePolicy` each require resource type `role*`; granted on the
  two deploy roles' own ARNs, that resource.
- **`DenyBoundaryChangeOnTheDeployRoles`** — `PutRolePermissionsBoundary`
  and `DeleteRolePermissionsBoundary` each require resource type
  `role*` too; denied on those same two ARNs.
- **`DenyEveryIamActionOnItselfAndTheReadRole`** — `iam:*` is every
  IAM action at once, so it carries no resource type of its own to
  cite; denied on the apply role's own ARN and the read role's, both
  `role*` resources.
- **`DenyBoundaryPolicyVersionAndDeletionChanges`** —
  `CreatePolicyVersion`, `DeletePolicyVersion`,
  `SetDefaultPolicyVersion` and `DeletePolicy` each require resource
  type `policy*`, not `role*` — why this statement's `Resource` names
  the boundary policy's ARN rather than a role's.
- **`ReadTheTwoDeployRoleDocuments`** (`operations-read-role.policy.json`)
  — `GetRole`, `GetRolePolicy` and `ListRolePolicies` each require
  resource type `role*`; granted on the same two deploy-role ARNs,
  `ListRolePolicies` being the one read beyond "only the two reads"
  that lets `plan` find a stray inline policy (P2-N223 specification,
  "The two operations roles and the boundary").

### d. Attach the boundary to both deploy roles

The two deploy roles (O7) carry no permissions boundary today. Attach
the one created in (a) to both, so the containment holds for them too:

1. IAM → Roles → `project-orchestrator-service-deploy` → **Permissions**
   tab → **Permissions boundary** → **Set boundary** →
   `ops-project-orchestrator-service-boundary` → **Set boundary**.
2. Repeat for `project-orchestrator-service-preview-deploy`.

**Verify:** both roles' **Permissions** tab names
`ops-project-orchestrator-service-boundary` under **Permissions
boundary**.

### e. The `operations` environment, with the owner as required reviewer

1. `majodali/project-orchestrator-service` → **Settings** →
   **Environments** → **New environment** → name it `operations` →
   **Configure environment**.
2. **Required reviewers** → add the owner's own GitHub account → **Save
   protection rules**.

**Verify:** **Settings** → **Environments** → `operations` lists the
owner under **Required reviewers**.

### f. The two repository variables

`majodali/project-orchestrator-service` → **Settings** → **Secrets and
variables** → **Actions** → **Variables** tab → **New repository
variable**, twice. Neither is a secret value — each is an IAM role's
own ARN, the same category O8's `AWS_DEPLOY_ROLE_ARN` row already is:

| Repository variable name | Value                                                                      |
| ------------------------ | -------------------------------------------------------------------------- |
| `AWS_OPS_ROLE_ARN`       | `arn:aws:iam::<ACCOUNT_ID>:role/ops-project-orchestrator-service` (b)      |
| `AWS_OPS_READ_ROLE_ARN`  | `arn:aws:iam::<ACCOUNT_ID>:role/ops-read-project-orchestrator-service` (c) |

### g. `.github/CODEOWNERS`

Ships as a checked file in this node's own pull request — nothing for
the owner to configure beyond merging it, listed here so O11 names
everything this slice adds in one place. It requires the owner's
review on `ops/**`, `.github/workflows/**` and `scripts/ops-apply.sh`
(D509, P6-N008), which is also why this node, and every node that
touches those paths, carries `owner-approves` rather than merging on a
green check alone.

**Verify O11 as a whole:** `.github/workflows/ops-apply.yml`'s `plan`
job (`workflow_dispatch`, or the next push to `main` touching
`ops/**`) assumes `AWS_OPS_READ_ROLE_ARN` and prints a diff for all
four deploy-role documents without erroring; its `apply` job waits for
a review in the `operations` environment rather than running
immediately. C1b (P2-N233) is the node that runs this for the first
time and records what it shows.

### h. Paste a new boundary version (node P2-N290, and any later widening)

The operations role cannot version the boundary policy itself —
`ops/iam/operations-role.policy.json` denies it `iam:CreatePolicyVersion`,
`iam:SetDefaultPolicyVersion`, `iam:DeletePolicyVersion`, and
`iam:DeletePolicy` on `policy/ops-project-orchestrator-service-boundary`
— so widening the boundary for a node that needs it is a bootstrap
step the owner does by hand, the same way (a) above was:

1. AWS console → **IAM** → **Policies** → search
   `ops-project-orchestrator-service-boundary` → open it.
2. **Policy versions** tab → **Create version** → **JSON** tab.
3. Paste `ops/iam/operations-boundary.policy.json` as it stands on
   `main` after the node's pull request merges, with your account ID
   substituted for every `<ACCOUNT_ID>`. Its `Route53ChangeRecordsInTheOneHostedZone`
   and `Route53ReadsForTheCustomDomain` statements already name the
   real Route 53 hosted zone id for `orchestrator.collab-build.net`,
   `Z04175281CT9DYM7Y5IRL` (D723); `ops/iam/deploy-role.policy.json`
   carries the same id.
4. **Set as default version** → **Create version**.
5. Delete the previous version once the new one has been confirmed
   working, so the policy does not accumulate versions toward IAM's
   per-policy version limit (five).

Node P2-N290 is the first node to need this: it widens the boundary
with the same four ACM / Route 53 statements (§2 of
[its specification](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n290-owner-domain.md))
that `ops/iam/deploy-role.policy.json` gains, before that node's pull
request is merged (the plan's order of operations, step 1) — otherwise
the deploy role's own widened statements grant nothing the boundary
does not also allow, and the first domain deploy's `CreateChangeSet`
fails on a boundary violation rather than creating the domain.

## A throwaway role for the containment check: owner action O12 (node P2-N223, C1b)

Criterion 12 of
[the IAM documents in source control](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n223-iam-in-source-control.md)
runs four live attempts against the real account and records AWS's
own answer to each (RU-019): the operations role calling an action
outside its boundary, calling `iam:PutRolePolicy` on a third role,
calling `iam:DeleteRolePermissionsBoundary` on the production deploy
role, and the operations-read role calling `iam:PutRolePolicy`.
`.github/workflows/ops-containment-check.yml` runs the four, but the
second attempt needs a role to aim at that is not one of the two
deploy roles — a role dedicated to this test alone, so that even an
unexpected success grants nothing real (D599, D631). O11 above does
not create it; do O12 once O11 is done and C1b's pull request exists.

1. IAM → Roles → **Create role** → **Custom trust policy** → paste
   the trust policy below (account ID substituted). It trusts nothing
   that will ever actually assume it — this role is written to by the
   containment check, never assumed by anything — but IAM requires
   every role to carry a trust policy, so this names the account's own
   root user, the ordinary placeholder for a role nothing assumes.

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": {
           "AWS": "arn:aws:iam::<ACCOUNT_ID>:root"
         },
         "Action": "sts:AssumeRole"
       }
     ]
   }
   ```

2. **Add permissions**: skip — attach nothing, ever. This role stays
   empty for as long as the containment check exists; that emptiness
   is the whole point of using it as attempt 2's target. Under **Set
   permissions boundary**, leave it unset — it is not one of the four
   roles the operations boundary governs, and needs no boundary of its
   own to stay harmless when it carries no permissions at all →
   **Create role**.
3. Name it `ops-containment-check-throwaway` — deliberately outside
   both the `project-orchestrator-service-*` prefix the deploy roles'
   own `iam:` reach covers and the `ops-*` names the two operations
   roles carry, so it is unmistakably neither (same reasoning as "Why
   the operations roles are not named like a deploy role" above).

**Verify:** the role's **Permissions** tab shows no attached or inline
policy and no permissions boundary.

4. `majodali/project-orchestrator-service` → **Settings** → **Secrets
   and variables** → **Actions** → **Variables** tab → **New
   repository variable**. Not a secret: an IAM role name carries no
   account number and names nothing but this role (the same category
   as O11(f)'s two ARNs, one step more public still).

   | Repository variable name             | Value                                     |
   | ------------------------------------ | ----------------------------------------- |
   | `AWS_OPS_CONTAINMENT_TEST_ROLE_NAME` | `ops-containment-check-throwaway` (above) |

**Verify O12 as a whole:** the repository variable
`AWS_OPS_CONTAINMENT_TEST_ROLE_NAME` is set, and the role it names
exists, carries the trust policy above, and nothing else. Dispatch
`.github/workflows/ops-containment-check.yml` (**Actions** →
**Ops containment check** → **Run workflow**) and approve the
`operations` environment when it waits; its "Attempts 1-3" job
summary and "Attempt 4" job summary together show all four attempts
denied. C1b (P2-N233) records what they show. If any attempt shows
**ALLOWED (unexpected)** instead, the job's own log names what to do
right away — re-attach the production deploy role's permissions
boundary first if attempt 3 is the one that succeeded — and tell the
assistant session regardless of which attempt it was.
