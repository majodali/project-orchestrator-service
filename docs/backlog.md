# Backlog

<!-- The single source of progress truth for this repository
     (methodology K-003): one dependency-ordered register of completed
     and upcoming work. Rewrite checked entries to describe what
     actually shipped — the completed section doubles as the
     implementation map. Update in the same commit as the work
     (W-003). This repository has no Plan register or Cost log of its
     own; those entries live in majodali/project-orchestrator's
     instances (docs/classification.md § Custom definitions) under
     node IDs from that repository's Plan register (e.g. P2-N007). -->

## Completed

- [x] **Methodology scaffolding and project skeleton** (node P2-N007,
      chunk 1 child A of
      [orchestration-service](https://github.com/majodali/project-orchestrator/blob/main/docs/plans/orchestration-service.md)) —
      README, `CLAUDE.md` Binding block, `docs/classification.md`
      (C1 / S1 / backend-service / serverless-aws, methodology v1.3.0,
      family `methodology` (member), `project-orchestrator` named as
      coordinating repository in prose pending the methodology's
      multi-repo update), this Backlog. Project skeleton: TypeScript/Node
      (`package.json`, `tsconfig.json`), a minimal `src/index.ts` entry
      point, a Vitest test setup with one smoke test, ESLint (flat config,
      typescript-eslint) and Prettier. Secret-hygiene baseline: `.gitignore`
      covers `.env*` and common credential file shapes, no secrets or
      environment files committed, and the environment-variable
      configuration convention is documented in README.md ahead of any
      real credential landing with later children. No service code yet —
      the MCP server, its tools, and the Lambda handler are chunk 1
      children B–E.

- [x] **Reachability slice** (chunk 1 child B, node P2-N008 in the
      coordinating repository) — a real MCP server over streamable
      HTTP: one tool, `service_identity` (name, version, build commit
      from `SERVICE_COMMIT`, configured project from `MCP_PROJECT`),
      served by a Hono app (`src/httpApp.ts`) shared byte-for-byte
      between the local dev entry point (`src/localServer.ts`,
      `npm run dev`) and the AWS Lambda entry point (`src/lambda.ts`,
      via `hono/aws-lambda`). Bearer-token auth on the transport
      (`src/auth.ts`; constant-time comparison; a server with no
      `MCP_AUTH_TOKEN` configured fails closed with 500 rather than
      accepting all callers). Stateless streamable HTTP
      (`WebStandardStreamableHTTPServerTransport`,
      `enableJsonResponse: true`) — a fresh server/transport per
      request, single JSON response per call, no session store,
      matching a Lambda-proxy-integration's request/response shape.
      Infrastructure: `template.yaml` (SAM: one Lambda behind an HTTP
      API, esbuild TypeScript bundling, no DynamoDB — this slice
      carries no plan-state logic, so none is provisioned; child C
      (node P2-N009) turned out not to need one either — reads
      reconcile from GitHub on every call, nothing cached in AWS — so
      DynamoDB now lands with child D alone, the advisory lease),
      `scripts/deploy.sh` (the one-command deploy:
      `sam build && sam deploy` with the auth token resolved from
      Secrets Manager via a CloudFormation dynamic reference, never a
      template literal). `docs/runbook.md` — deploy procedure, written
      before any owner action was requested, naming every human step as
      one of O1/O2/O4/O5 (O3, the GitHub App, is out of scope for this
      child). `docs/mcp-enlistment.md` +
      `docs/mcp-enlistment.template.json` — the `.mcp.json` shape and
      where it goes, proposed rather than committed to the coordinating
      repository (that commit is the Orchestrator's/owner's to make).
      Local verification only (this session held no AWS credentials):
      `npm test` (unit + integration tests against the Hono app
      in-process), a real local process (`npm run dev`) exercised over
      real HTTP with curl — `/health` unauthenticated, `/mcp` rejecting
      no-token and wrong-token calls with 401, accepting the correct
      token and answering `tools/list` and `tools/call service_identity`
      correctly, and the `initialize` handshake exercised too — and the
      exact Lambda bundle (`sam build`,
      validated with `sam validate --lint`) invoked directly against a
      synthetic API Gateway v2 event with the same results. **Not
      verified**, and blocking the gate's G2/G7/I6 criteria: an actual
      AWS deployment, the deployed endpoint's cold/warm latency
      (`docs/runbook.md` Step 8 records placeholders pending this), and
      enlistment from a real local and web Claude Code session against
      that deployment — each needs owner actions O1/O2/O4 (and O5 if
      the web surface needs it) this session cannot perform. See task
      T008's report for the full account.

- [x] **Rework: fix the deployed 404 (post-deploy defect, node
      P2-N008)** — the owner deployed the reachability slice above and
      every path returned 404. Root cause: `template.yaml`'s HttpApi
      had `StageName: !Ref Stage` (`prod`), so the invoke URL carried a
      `/prod` segment and API Gateway handed Lambda `rawPath =
/prod/health` / `/prod/mcp`; `src/httpApp.ts` only ever registers
      `/health` and `/mcp`, so Hono 404d before auth was ever reached
      (confirmed live: `/health`, `/mcp` unauthenticated, and `/mcp`
      with a bad token all 404d with Hono's plain-text body, not API
      Gateway's own JSON 404 — the function was being invoked; only the
      path failed to match). Fix: `template.yaml`'s `HttpApi` now pins
      `StageName` to the API Gateway reserved name `$default` (a
      literal, not `!Ref Stage`) so the invoke URL and `rawPath` carry
      no stage segment, identical to local — the one-Hono-app,
      no-local/deployed-drift design's deliberate property, preserved
      rather than routing around it with a stage-named Hono basePath.
      `Stage` is kept (still referenced by `scripts/deploy.sh`) but now
      only labels a deployment as a resource tag (`Tags: Stage: !Ref
Stage` on `McpFunction` and `HttpApi`) rather than selecting the
      API's stage; its parameter description, `scripts/deploy.sh`'s
      comment, and `docs/runbook.md`'s new "Why the endpoint has no
      stage segment" note all say so, so it is not "tidied" back to
      `!Ref Stage` later. The `Endpoint` output no longer appends
      `/${Stage}`. Regression test added — `test/lambda.test.ts` — that
      invokes the real exported `handler` (the same `hono/aws-lambda`
      wrapper the deployed function runs) with a synthetic API Gateway
      v2 event shaped like what the deployed HTTP API actually sends
      (`rawPath: "/health"` / `"/mcp"`, no stage segment) and asserts
      200; a companion test with `rawPath: "/prod/health"` documents
      the original defect (404), and both are new tests — no existing
      test was weakened or changed. `docs/runbook.md` Step 8's latency
      table now records the first real measurement from a cloud session
      against the (pre-fix) live endpoint — cold ~1.70s, warm
      ~0.35–0.60s — noted as taken before this fix but still valid
      (they measure the API Gateway + Lambda round trip, which the fix
      does not change), with the 30s `.mcp.json` timeout noted as ample
      headroom. `README.md`'s Build/run/test section and the runbook
      both flag the `$default` pinning so it is not undone by a future
      "tidy the template" pass.
      Verified this session: `npm run build`, `npm test` (18/18
      passing, including the 3 new regression tests), `npm run lint`,
      `npm run format`, `sam validate --lint`, and `sam build` (rendered
      `.aws-sam/build/template.yaml` confirmed `StageName: $default`
      and the `Stage` tag on both resources) — all clean. **Not
      verified**, needing the owner's redeploy: that the live endpoint
      actually answers `/health` and `/mcp` post-fix, and a fresh
      cold/warm latency measurement if a more precise number than the
      pre-fix one is wanted (not required — the pre-fix figures still
      hold per the note above). See task T009's report for the full
      account.

- [x] **Plan-state read** (chunk 1 child C, node P2-N009) — `plan_read`,
      the first real plan-state MCP tool. `src/planRegister/parser.ts`
      parses `docs/plan-register.md`'s grammar (cited to
      `docs/process/plan-register.md` in the coordinating repository,
      not restated) into structured nodes: ID, stage, hold marker,
      title, best-effort `label: target` links (plus the verbatim
      post-em-dash `annotation`, so a non-link annotation like the real
      register's P1-N006 line is never lost), and parent/child edges
      from list nesting. A node-like line that fails to parse, or a
      duplicate ID, is recorded in a structured `errors` list naming
      the line and reason — never a silently dropped node — while
      every other node still parses. `subtreeIds` answers subtree
      queries (a node and its descendants only). Round-trip-tested
      against a byte-for-byte copy of the coordinating repository's
      real register (`test/fixtures/plan-register.sample.md`, 19
      nodes, 0 parse errors — matching
      `plugin/scripts/form_check.py`'s independent count on the same
      text there) plus constructed malformed-line, duplicate-ID, and
      hold-marker cases. GitHub access:
      `src/planRegister/registerFetcher.ts` (`GithubAppRegisterFetcher`)
      resolves a ref (or the repository's default branch, when none is
      given) to a commit SHA via the GitHub Commits API, then fetches
      `docs/plan-register.md`'s content pinned to that exact SHA via
      the Contents API — so the SHA an answer reports is always the
      commit its content came from. `src/planRegister/githubAppAuth.ts`
      mints the installation access token: an App JWT via
      `universal-github-app-jwt` (a small, official octokit-org,
      zero-dependency package — chosen over the full
      `@octokit/auth-app`, which also pulls in OAuth strategies this
      service never uses, and over hand-rolled JWT signing), exchanged
      for an installation token, cached in memory until shortly before
      expiry so a warm Lambda container reuses it instead of minting
      fresh on every call. `RegisterFetcher` is the injectable seam I5
      calls for: every test above and the tool's own contract tests
      (`test/planRead.test.ts`) run against a stubbed fetcher or an
      injected fake `fetch` — no real GitHub credentials anywhere in
      this repository. There is no local-disk or unauthenticated-URL
      fallback for register content anywhere in `src/` —
      `GithubAppRegisterFetcher` is the only production implementation
      of `RegisterFetcher` (I5: "no tool derives plan state from
      anything but repository content fetched through the GitHub
      App"). `src/planReadTool.ts` registers `plan_read` (input:
      optional `ref`, optional `nodeId` for a subtree query; output:
      `ref`, `sha`, `fetchedAt`, `rootIds`, `nodes`, `errors` — every
      response carries its source SHA and fetch time, never optional).
      Wired into `src/mcpServer.ts` / `src/httpApp.ts` via an optional
      `planRegisterFetcher` override threaded through both (test-only;
      production call sites omit it and get
      `src/planRegister/defaultFetcher.ts`'s real, lazily-built,
      GitHub-App-backed fetcher — built from environment configuration
      only when the tool is actually called, so a server with no
      GitHub App configured still starts and lists `plan_read` cleanly,
      and only the call itself reports the missing `GITHUB_APP_*`
      variable(s) by name). `src/githubAppConfig.ts` reuses the
      existing `MCP_PROJECT` variable for which repository to read
      rather than adding a second one that could disagree with it.
      `template.yaml`: three new parameters (`GithubAppId`,
      `GithubAppInstallationId` — not secret; the private key
      resolved via a CloudFormation dynamic reference at deploy time,
      the same pattern as `AuthTokenSecretName`, never a literal),
      wired into the Lambda's environment as `GITHUB_APP_ID` /
      `GITHUB_APP_INSTALLATION_ID` / `GITHUB_APP_PRIVATE_KEY`. The
      function `Timeout` moved from 10s to 20s (`plan_read` can make up
      to four sequential GitHub API round trips; still comfortable
      headroom under the enlistment file's 30s per-server timeout — not
      yet measured against a real deployment, see below).
      `scripts/deploy.sh` now requires `GITHUB_APP_ID` /
      `GITHUB_APP_INSTALLATION_ID` /
      `GITHUB_APP_PRIVATE_KEY_SECRET_NAME` alongside the existing
      required variables. `docs/runbook.md` gained Step 2 ("Configure
      GitHub App access (O3)" — create, install, and record the App's
      ID and installation ID, store its private key in Secrets Manager
      the same way Step 1 stores the bearer token) and a `plan_read`
      verification call in what is now Step 6, both filed under owner
      action **O3** (already named by the parent plan — not a new
      action outside O1–O6); Steps 2–7 renumbered to 3–8 and every
      cross-repository-internal reference to a step number
      (`docs/mcp-enlistment.md`, this Backlog's own Step-8 references
      above) updated in this same commit so no link goes stale.
      Verified this session: `npm run build`, `npm test` (60/60
      passing — the pre-existing 18 unaltered, 42 new), `npm run lint`,
      `npm run format`, all clean; `template.yaml` checked for valid
      YAML and correct parameter/environment wiring (no `sam` CLI
      available in this session, so `sam validate --lint` and
      `sam build` were **not** run — unlike node P2-N008, which had
      it). **Not verified**, and blocking this criterion until owner
      action **O3** (create and install the GitHub App, store its
      private key) is complete: `plan_read` against the real, deployed
      service — "a session reads P2 nodes and their stages through it"
      — and `plan_read`'s actual cold/warm latency (`docs/runbook.md`
      Step 8). See task T010's report for the full account, including
      the cross-check against `plugin/scripts/form_check.py` and the
      Backlog additions this session identified but did not execute.

- [x] **Plan-state update with the advisory lease** (chunk 1 child D,
      node P2-N010) — `plan_lease_acquire` / `plan_update` / `plan_confirm`
      / `plan_lease_release` (`src/planWriteTools.ts`), the three-step
      git-authoritative write model: this service never writes git and
      holds no repository write credential (G4) — `plan_update`
      validates a requested stage transition against the node
      lifecycle and the register as it currently stands in git, and
      returns the exact edit (file, the line as it is, the line as it
      should be) for the calling session to apply, commit with its own
      documentation (W-003), and push itself; `plan_confirm` then
      checks the pushed commit actually carries it. The shared grammar
      unit is adopted (RU-012): the coordinating repository's canonical
      `plugin/scripts/lib/plan-register.ts` and its conformance corpus
      are vendored byte-for-byte into `src/planRegister/vendored/` via
      `sync_shared_unit.ts`, and this repository's own
      `src/planRegister/parser.ts` / `types.ts` — a hand-maintained
      second copy of the same grammar since node P2-N009 — are now thin
      re-exports of it (`README.md`'s "The vendored register grammar
      unit, and its drift check" records the re-vendor/`--check`
      command; `.prettierignore` and `eslint.config.js` exclude the
      vendored tree, generated, not authored here). The P2-N009
      stage-vocabulary finding (the parser passed an out-of-vocabulary
      stage like `[verifiying]` through as fact) is closed for the
      write path: `src/planRegister/transitions.ts`'s `isKnownStage`
      checks every current and requested stage against the vendored
      unit's `STAGES`, carried there as data (D5 — "no policy in the
      unit"), and refuses anything outside it, naming
      `docs/process/plan-model.md`; the read path (`plan_read`) is
      unchanged; that vocabulary is exported but only the write path
      enforces it, which is the first tool for which the question has
      a practical answer. The transition table itself
      (`src/planRegister/transitions.ts`, I2) cites
      `docs/process/plan-model.md`'s node-lifecycle table directly:
      every documented forward exit, backward moves to any earlier
      stage (rank-ordered, with `broken-down` and `executing` sharing
      one rank as parallel branches — a lateral hop between them is
      refused as neither the documented forward exit nor a move to an
      earlier stage, this node's own reading of a case the table does
      not spell out explicitly; see that file's doc comment), and the
      register-structure invariant (`checkStructural`, mirroring
      `plugin/scripts/lib/form-check-core.ts`'s `INTERIOR_OK` set) so a
      legalized transition can never immediately fail the coordinating
      repository's own `register-structure` check. The edit itself
      (`src/planRegister/updateEngine.ts`, I1) is the smallest possible
      text change — the stage bracket on one line, nothing else —
      located by the node-ID marker preceding it rather than by
      searching for the stage text, so a title or annotation repeating
      the stage word is never touched; proven byte-identical to a hand
      edit operationally, not by argument:
      `test/planUpdateGitExercise.test.ts` builds a real, throwaway
      local git repository (never the coordinating repository, which
      stayed read-only and untouched this whole node), applies the same
      transition on one branch by hand and on a second branch by taking
      `plan_update`'s returned edit verbatim, and asserts `git diff`
      between the two branches' `docs/plan-register.md` is empty — it
      is; the same file's second case is I3 — a deliberately induced
      divergence (a commit that never actually lands the edit) makes
      `plan_confirm` refuse, naming the file and the line and showing
      both the actual and expected stage, without releasing the lease —
      the R10 detection, exercised, not reasoned about (both
      transcripts are in task T024's report). The lease (decision 7):
      `src/planRegister/leaseBackend.ts`'s `LeaseBackend` interface, one
      fixed lease item (chunk 1 scope — this repository only),
      acquire/release as DynamoDB conditional writes
      (`src/planRegister/dynamoLeaseBackend.ts`); TTL expiry is enforced
      in application logic (`expiresAt < :now` in the
      `ConditionExpression`) rather than trusted from DynamoDB's own TTL
      sweep, which AWS documents as lagging real time by up to about 48
      hours — that attribute is set anyway, as best-effort cleanup, not
      the mechanism. `src/planRegister/inMemoryLeaseBackend.ts` is what
      every test, and a local `npm run dev` session with no AWS
      configured, uses instead (the same injectable-seam pattern
      `RegisterFetcher` established at P2-N009); it is never reachable
      from production wiring. `template.yaml` gained `LeaseTable`
      (`AWS::DynamoDB::Table`, pay-per-request, TTL on `ttl`) and a
      `DynamoDBCrudPolicy` scoped to it on `McpFunction`; no new owner
      action or secret — `LEASE_TABLE_NAME` is wired automatically by
      `sam deploy`. Verified this session: `npm run build`, `npm test`
      (123/123 passing — the pre-existing 60 unaltered, 63 new,
      including the two real-git I1/I3 exercises), `npm run lint`,
      `npm run format`, all clean. **Not verified**, needing a `sam` CLI
      this session did not have (the same gap node P2-N009's follow-up
      records): `sam validate --lint` and `sam build` against the
      `LeaseTable` addition — the template was checked only by parsing
      the YAML and reading the rendered structure. **Not verified**,
      needing the owner's deploy and a real session: the tools against
      the deployed service, and a real end-to-end transition through
      the gate demonstration itself (G3/G4) — chunk 1's remaining child
      (P2-N011) and the gate are still ahead. See task T024's report
      for the full account, including the packet-widening reads and the
      Backlog additions this session identified but did not execute.

- [x] **Rework: fix the lease-release reserved-word defect (post-deploy
      defect, node P2-N010)** — the chunk 1 gate demonstration moved a
      real node through a real stage transition against the deployed
      service; `plan_confirm` succeeded, then the first-ever production
      call into the lease table failed to release the lease:
      `confirmed, but could not release the lease: could not reach the
write-lease store: 1 validation error detected: Invalid
ConditionExpression: Attribute name is a reserved keyword;
reserved keyword: token`. Root cause:
      `src/planRegister/dynamoLeaseBackend.ts`'s `releaseLease` used
      `ConditionExpression: "token = :token"` — `token` is one of
      DynamoDB's reserved words, rejected unless aliased. `acquireLease`
      (`attribute_not_exists(pk) OR expiresAt < :now`) and `readLease`
      (no expression) use no reserved words, checked and confirmed
      unaffected. Fix: `#token = :token"` with
      `ExpressionAttributeNames: { "#token": "token" }`. The design is
      unchanged — same lease shape, same TTL semantics (still the
      authoritative expiry mechanism; not touched), same four tools; the
      lease was never at risk because this service holds no write
      credential and the lease self-releases by TTL when release fails.
      Why every one of the pre-existing 124 tests missed this: all of
      them run `InMemoryLeaseBackend`, and `DynamoLeaseBackend`'s own
      contract test (`test/leaseBackend.test.ts`) uses a fake client
      that reads `ExpressionAttributeValues` directly and never parses
      the expression string DynamoDB actually validates — the same
      "check that cannot fail in the environment the code runs in"
      shape as the ESM-bundle and `$default`-stage defects. New:
      `src/planRegister/dynamoReservedWords.ts` (a reconstruction —
      declared partial and why in its own doc comment; this session had
      no network access to AWS's reserved-word documentation page and
      declined an unverified, suspiciously well-timed third-party npm
      package offering "the complete list" instead) and
      `src/planRegister/dynamoExpressionSafety.ts`
      (`findUnaliasedReservedAttributeNames`, generalizing to any
      `ConditionExpression` / `KeyConditionExpression` /
      `ProjectionExpression` / `UpdateExpression` / `FilterExpression`
      this file builds, not just the one already found).
      `test/dynamoExpressionSafety.test.ts`: unit tests of that checker,
      plus one integration test that drives the real
      `DynamoLeaseBackend` through a recording fake client and asserts
      every command it actually sends is reserved-word-safe — proven to
      catch the defect by reverting the fix and watching it fail with
      `token` named, then restoring it and watching it pass (both
      transcripts in task T027's report), not merely written and
      assumed to work. `docs/runbook.md` gained a Troubleshooting entry
      recognizing this exact production error message. No existing test
      altered (W-002); 6 new tests, 130/130 passing. Verified this
      session: `npm run build`, `npm test` (130/130), `npm run lint`,
      all clean — still no AWS credentials or Docker, so the fix is
      verified against the reserved-word list and the real command
      shapes `DynamoLeaseBackend` builds, not against a real DynamoDB
      table. **Not verified**, needing the owner's redeploy: the fixed
      `releaseLease` against the real `LeaseTable` (the next
      `plan_lease_release` / `plan_confirm` call against the deployed
      service). See task T027's report for the full account.
- [x] **Rework: fix the ESM/CJS bundle outage — production 500s on
      every route (node P2-N010 rework)** — the owner merged and
      deployed the write path above; every route, including the
      unauthenticated `GET /health`, started returning API Gateway's
      own `{"message":"Internal Server Error"}`, meaning the Lambda
      function never initialized. Root cause: `@aws-sdk/client-dynamodb`
      (the write path's new dependency) reaches
      `@smithy/node-http-handler`, which is CommonJS and `require()`s
      Node builtins (`node:https`, etc.); `package.json`'s
      `bundle:lambda` and `template.yaml`'s `BuildProperties` (what
      `sam build` actually uses to bundle — the two are kept in sync,
      not one derived from the other) both build with `--format=esm`,
      under which there is no ambient `require`, so esbuild's own
      dynamic-require shim threw an error at import time — every cold
      start. Fix (option (a) of three considered): an esbuild banner,
      on both build paths, that defines a real `require` via
      `node:module`'s `createRequire` before any bundled code runs, in
      `package.json`'s script and the equivalent
      `BuildProperties.Banner` (a generic esbuild CLI passthrough SAM's
      Node.js esbuild workflow already supports, confirmed by reading
      `aws_lambda_builders`' own source, not assumed) in
      `template.yaml`. Chosen over (b) bundling as CommonJS (correct,
      but a larger change touching `template.yaml`'s `Handler`
      extension and the deployment surface for no benefit over (a)) and
      over (c) marking `@aws-sdk/*` external and relying on the managed
      Node 22 runtime to provide it (rejected: this session had no way
      to verify the runtime actually bundles a compatible
      `@aws-sdk/client-dynamodb`, and guessing wrong here reproduces
      this exact outage) — the AWS-documented remedy for CJS-dependency
      interop in an ESM esbuild bundle, and the smaller change of the
      two verified options. Nothing in `src/`, the lease, the
      transition table, or the vendored grammar unit changed — this was
      a build-configuration defect only. No deploy procedure or
      parameter changed (`docs/runbook.md`'s new "Why the bundle
      carries an esbuild banner" note and a new Troubleshooting entry);
      a stack deployed before this fix needs a redeploy of the existing
      Step 3 with the fixed `template.yaml`, nothing more. The second
      defect, which mattered as much: the check that should have caught
      this before it shipped, used on every prior task, was
      `node -e "import('...')"` against the built bundle — `node -e`
      evaluates in CommonJS mode, and Node attaches `require` to
      `globalThis` for that mode, so esbuild's shim finds it and the
      bundle loads without error, a false negative; the deployed Lambda
      loads the identical `.mjs` file through Node's real ESM loader,
      which has no such global. Fixed by shipping a committed
      regression test, `test/lambdaBundle.test.ts`, that builds the
      bundle fresh (running `package.json`'s own `bundle:lambda` script
      — one source of truth, not a second, copied esbuild invocation)
      and imports it from a real `node` subprocess in genuine ESM mode
      (`node --input-type=module -e`), asserting a callable `handler`
      export; proven by reverting the banner, watching the test fail
      with the exact production error, then restoring it and watching
      the test pass (both transcripts in task T025's report). A related
      discovery while building that test: a plain
      `await import(bundlePath)` from inside a Vitest test does not
      reproduce the failure either against the unfixed bundle —
      Vitest/Vite's own module runner is a second instance of the same
      false-negative trap, not fixed here (see "The false-negative
      artifact-validation trap, generalized" below). No other committed
      check in this repository validates a built artifact at all
      (`test/lambda.test.ts` imports `src/lambda.ts`, the TypeScript
      source, never a build output) — searched for and not found
      elsewhere in this session. `eslint.config.js`'s `ignores` also
      gained `dist-lambda/**` and `.aws-sam/**` (alongside the existing
      `dist/**`), since `test/lambdaBundle.test.ts` now leaves a real
      bundle in the working tree after every `npm test`, which
      `npm run lint` would otherwise trip over — a latent gap in the
      lint config that predates this node but was only now exercised.
      Verified this session: `npm run build`, `npm run lint`,
      `npm test` (124/124 passing — the pre-existing 123 unaltered, 1
      new), and `npm run format` (clean on every file this session
      touched; `docs/backlog.md` had a pre-existing Prettier violation
      on `main` before this session's edits, reformatted incidentally
      by this commit's own rewrite of it — not a change made to satisfy
      this node's own criteria). This session also had a working AWS
      SAM CLI available (not true of node P2-N009's or P2-N010's own
      sessions) and ran `sam build` and `sam validate --lint` against
      the fixed `template.yaml` directly — both succeeded, and the real
      `sam build` artifact (`.aws-sam/build/McpFunction/lambda.mjs`,
      not just `dist-lambda/lambda.mjs`) was independently confirmed to
      load under a real ESM subprocess and answer a synthetic
      `GET /health` event with `200`. This closes the two "no SAM CLI
      available" follow-up items below for the build/validate step
      specifically (not for a real `sam deploy`, which needs AWS
      credentials this session did not have) — see those entries,
      rewritten to record it, below.

- [x] **`sam validate --lint` / `sam build` for the GitHub App wiring**
      (node P2-N009 follow-up) — run this session (the node P2-N010
      ESM-bundle-outage rework above), which had a working AWS SAM CLI:
      both succeeded against the current `template.yaml`, including the
      `GithubAppId` / `GithubAppInstallationId` /
      `GithubAppPrivateKeySecretName` parameters and their environment
      wiring. Not run: a real `sam deploy` (needs AWS credentials this
      session did not have) and the owner action O3 prerequisites
      `plan_read`'s own re-verification entry (Upcoming) still needs.

- [x] **`sam validate --lint` / `sam build` for the `LeaseTable`
      addition** (node P2-N010 follow-up) — run this session (the same
      SAM CLI availability as the GitHub App wiring item above): both
      succeeded, including the `LeaseTable` resource, `LEASE_TABLE_NAME`
      environment wiring, and the `DynamoDBCrudPolicy` scoped to it, and
      the new `BuildProperties.Banner` this session's own rework added.
      Not run: a real `sam deploy` (needs AWS credentials this session
      did not have).

- [x] **Migrated to methodology v1.4.0** — 2026-08-31, following the
      coordinating repository
      ([majodali/project-orchestrator](https://github.com/majodali/project-orchestrator)
      PR #3) so the two repositories in this project do not declare
      different compliance targets. All four v1.4.0 amendments carry
      migration-note _none_ or _none mandatory_, so the pin bump and
      the Binding block are the whole migration. Two of them touch
      this repository's future rather than its present: the prose
      rules P-001–P-006 bind new and edited prose from adoption, and
      the **Workflow declaration format** now requires three parts
      (ordered stages, designated live stage, Backlog default rule)
      in a canonical form — this repository declares no Workflow
      today, so it carries no duty, but the format applies the moment
      the deploy workflow is declared. The multi-repo relationship
      field is **not** in v1.4.0, so the prose statement naming the
      coordinating repository in
      [docs/classification.md](classification.md) stays as it is.

- [x] **Migrated to methodology 1.5.0** — 2026-09-02, following the
      coordinating repository
      ([majodali/project-orchestrator](https://github.com/majodali/project-orchestrator)
      PR #5) so the two repositories in this project do not declare
      different compliance targets. Five of the six v1.5.0 amendments
      carry migration-note _none_. The sixth, the W-008 bootstrap
      cache, carries the release's one action: `CLAUDE.md` now holds
      the rule's prescribed reporting block verbatim, copied from
      W-008's **Required bootstrap text** field and verified
      byte-identical. Amendments touching this repository's future
      rather than its present: W-008 now scopes report duties by
      audience, so a delegated session reporting to the orchestrator
      addresses the agent audience and omits the restatement and
      novelty parts; and K-010's new converse holds that in an
      `active` document a passage contradicting a recorded decision
      is false rather than stale, and is corrected where it is found.
- [x] **Alias-aware lease-table selection, failing closed** (node
      P2-N015, child C of
      [deploy from CI on merge](https://github.com/majodali/project-orchestrator/blob/main/docs/specs/p2-n012-deploy-from-ci-on-merge.md)) —
      **stage: development** (docs/classification.md's Workflow
      declaration, P1: this commit is not yet merged to `main`, so it
      has not gone through the pipeline's publish/smoke/promote cycle
      at all — the "checked ⇒ live" default does not hold for it yet;
      update this marker once it merges and node P2-N016's pipeline
      promotes it, or leave it as `preprod` if that promotion fails) —
      one published Lambda version now answers two aliases, `live`
      (production) and `preprod`; the handler reads its own invoked
      qualifier from the Lambda context
      (`c.env.lambdaContext.invokedFunctionArn`, via `hono/aws-lambda`
      — the field and path child A's finding,
      `docs/findings/alias-assumptions.md`, names) and resolves the
      lease table from it: `live` → `LEASE_TABLE_NAME`, `preprod` →
      the new `PREPROD_LEASE_TABLE_NAME`. Any other qualifier —
      `$LATEST` included, and an unqualified invocation — is refused,
      naming the qualifier it saw
      (`src/planRegister/aliasLeaseTable.ts`,
      `UnrecognizedLambdaQualifierError`). Fail-closed is scoped to
      Lambda by construction, not by an environment check: the
      resolution only runs when `src/httpApp.ts` finds a Lambda
      context on the request; the local dev server and every test
      never populate that field, so they keep resolving
      `LEASE_TABLE_NAME` through the pre-existing, unchanged
      `getDefaultLeaseBackend` (I7 — the existing 131-test corpus
      passes unaltered; no test was rewritten). `service_identity`
      reports the invoked qualifier and the resolved lease table name
      (never an ARN or account identifier, S-001) — absent entirely
      (not `null`) when there is no Lambda context or when the
      qualifier was refused with no table resolved, which is what
      keeps the pre-existing four-field `toEqual` assertion on
      `service_identity`'s output in `test/httpApp.test.ts` passing
      unchanged even though the response shape grew two optional
      fields.
      `template.yaml`: `PreprodLeaseTable` (a second, permanent
      DynamoDB table, matching `LeaseTable`'s key schema and TTL
      configuration exactly); `LiveAlias` and `PreprodAlias`, both
      plain `AWS::Lambda::Alias` resources — deliberately **not**
      SAM's `AutoPublishAlias` sugar, which republishes and repoints
      its alias on every code-changing deploy and would defeat
      "deploy, then promote" the first time CI ran (child A's finding,
      assumption 5, sourced to AWS's own gradual-deployment
      documentation, which uses an alias literally named `live` in its
      own example of this exact trap). `LiveAlias.FunctionVersion`
      comes from a new `LiveVersion` parameter that
      `scripts/deploy.sh` reads back from the alias's real current
      state (`aws lambda get-alias --name live`) before every ordinary
      deploy and passes back unchanged, so CloudFormation sees no
      declared change and never touches the alias (I4) — promotion is
      a direct `aws lambda update-alias` call, outside CloudFormation,
      left to child D. `PreprodAlias.FunctionVersion` (a new
      `PreprodVersion` parameter) needs no such protection, since
      `preprod` is supposed to move on every deploy and child D
      repoints it directly as part of the deploy-and-smoke sequence.
      `PreprodFunctionUrl` (`AWS::Lambda::Url`, `Qualifier: preprod`,
      `AuthType: NONE` — the same application-level bearer-token auth
      the production endpoint carries, not IAM auth) plus the
      `AWS::Lambda::Permission` public-invoke grant it needs. The
      production HTTP API integration, route, and invoke permission
      are now declared explicitly (`AWS::ApiGatewayV2::Integration` /
      `Route` / `AWS::Lambda::Permission`) rather than through SAM's
      `Events:` sugar on `McpFunction` — sugar has no way to bind to
      an alias, and `IntegrationUri: !Ref LiveAlias` is what actually
      binds production traffic to `live` (I3 — the template exposes no
      third externally reachable path and no unqualified one; the two
      aliases' Function URL / HTTP API integration are the only
      routes). `McpFunction`'s execution role gained a second
      `DynamoDBCrudPolicy`, scoped to `PreprodLeaseTable` — one
      function serves both aliases, so its role needs both tables'
      worth of access; the qualifier read at request time, not a
      narrower IAM grant, is what keeps a `preprod` invocation from
      ever touching the production table. The
      `secretsmanager:GetSecretValue` grant the smoke test needs
      (plan, "The smoke test, and where its token comes from") is
      **not** added here: it belongs to the deploy role's own
      permissions, which this stack does not define and which O7
      already names as an owner attestation — see this task's report
      (T032) for the reasoning.
      No npm dependency added (R14). Tests:
      `test/aliasLeaseTable.test.ts` (pure-function coverage of the
      qualifier parse/resolve, every qualifier shape);
      `test/defaultLeaseBackend.aliasAware.test.ts` (the lazy backend
      and its cache, offline — constructing a real `DynamoDBClient`
      does no I/O, but no test here ever calls `.send()`);
      `test/httpApp.test.ts` and `test/lambda.test.ts` gained new
      blocks driving the _real_ handler wiring — the actual Hono app
      via `c.env` and the actual exported Lambda `handler` with a
      realistic `LambdaContext`, respectively — rather than calling
      the parsing helper directly with a string, per this task's own
      warning about checks that prove nothing about the deployed path.
      Each new assertion was proven able to fail: disabling the
      fail-closed refusal, and separately widening the Lambda-scoping
      to apply with no Lambda context at all, were each tried and
      watched break every dependent new test **and** the pre-existing
      `service_identity` shape test, then reverted; see T032's report
      for the exact failure messages. 167/167 tests passing (131
      pre-existing, unaltered; 36 new).
      Verified this session: `npm run build`, `npm run lint`,
      `npm test`, `npm run format`, `sam validate --lint`, and
      `sam build` (a working AWS SAM CLI was available this session) —
      all clean; the built bundle was also independently loaded under
      a real ESM subprocess and its `handler` export confirmed
      callable. **Not verified**, needing the owner's deploy (child D,
      node P2-N016, and O1/O2/O7): the alias binding actually holding
      in a real account, the Function URL's real event shape reaching
      `hono/aws-lambda` unmodified, and — the property this whole
      child exists to establish — that a second, template-changing
      deploy leaves `live` at whatever version was last promoted
      rather than resetting it (I4). See task T032's report for the
      full account, including the `scripts/deploy.sh` read-back
      reasoning and the proved/unproven split.

- [x] **Deploy prerequisites cleared: the deploy role's IAM policy and the `GITHUB_`-variable naming fix** (node P2-N012 child D prep, node P2-N016, task T033) — the two owner actions that were blocking child D on contact with reality (O7's permissions being sized only for the promote step and never for `sam build && sam deploy`; O8's three required variable names starting with `GITHUB_`, which GitHub's repository-variable naming rule forbids) are now both documented and closed out, with no change to `scripts/deploy.sh` or `template.yaml`. `docs/deploy-role-permissions.md` is new: a complete IAM policy, derived resource by resource from `template.yaml` and cross-checked against the AWS SAM developer guide and the AWS Service Authorization Reference (both read and cited 2026-09-01), covering `sam deploy --resolve-s3 --capabilities CAPABILITY_IAM` end to end — including the second, SAM-managed CloudFormation stack `--resolve-s3` creates for its artifact bucket, which is easy to miss — plus the promote/smoke grants child D will need (`lambda:PublishVersion`/`UpdateAlias`/`GetAlias`, `secretsmanager:GetSecretValue` on both secrets `template.yaml` dynamically resolves, not only the one O7's plan text names). Every action that cannot be scoped to a specific resource ARN is named and cited rather than granted silently (`cloudformation:GetTemplateSummary` and all four `apigateway:POST`/`GET`/`PATCH`/`DELETE` authoring actions — the Service Authorization Reference's own "Resource types" table for Amazon API Gateway Management V2 is empty). The target OIDC trust policy is included for the owner to compare the live one against (I2 is owner-attested; no dispatched session holds AWS credentials to read it directly). `docs/runbook.md` gained a new "CI deploy prerequisites: owner actions O7 and O8" section: confirmed, against GitHub's own variables reference read 2026-09-01, that the `GITHUB_` prefix ban applies to configuration variables (the `vars` context) and not to environment variables generally — only to the specific, enumerated list of GitHub's own defaults, which the three `GITHUB_APP_*` names are not on — so the fix needed no `scripts/deploy.sh` change: three repository variables are stored under new, unprefixed names (`SERVICE_GITHUB_APP_ID`/`SERVICE_GITHUB_APP_INSTALLATION_ID`/`SERVICE_GITHUB_APP_PRIVATE_KEY_SECRET_NAME`, chosen and stated once) and an `env:` mapping block, given verbatim as the contract for child D to implement, translates them back to the names the script requires. Confirmed from `scripts/deploy.sh`'s own `${VAR:?message}` guards that it fails closed on an unset-or-empty value; recorded as a residual risk, not a defect, that it cannot distinguish "set to something unexpected" from "set correctly" if GitHub ever adds one of these three names to its own defaults list. No `.md` file outside `docs/deploy-role-permissions.md`, `docs/runbook.md`, and this Backlog was touched, and neither `scripts/deploy.sh` nor `template.yaml` changed.
- [x] **Pull-request checks that cannot deploy** (node
      P2-N012 child B, node P2-N014) — `.github/workflows/checks.yml`,
      the first workflow file in this repository. Triggers on the
      plain pull-request event only (never a push to `main`, and never
      the variant of the pull-request event that runs with
      base-branch permissions and secrets against untrusted head
      content); declares `permissions: contents: read` at the
      workflow level with no job-level override and no OIDC token
      permission anywhere in the file, so no job here can assume the
      deploy role (criteria G1, I2). Four independent jobs, each its
      own named check once branch protection requires it — see
      `docs/runbook.md`, "Pull-request checks (branch protection,
      O10)," for the exact names a repository admin selects: `Build`
      (`npm run build`), `Lint` (`npm run lint`), `Test` (`npm test`),
      and `SAM validate --lint` (via `aws-actions/setup-sam`). The
      three third-party actions used (`actions/checkout`,
      `actions/setup-node` — GitHub's own actions count as
      third-party for this purpose — and `aws-actions/setup-sam`) are
      pinned to full 40-character commit SHAs, each with the released
      version in a trailing comment, resolved from each project's own
      published tags at execute time (R14, I6). No npm dependency
      added. Closes the `.aws-sam/**` lint-hygiene gap this child was
      asked to check: `eslint.config.js` and `.gitignore` already
      carried the `.aws-sam/**` / `.aws-sam/` exclusion (added
      incidentally by the ESM-bundle-outage rework above, before this
      node existed); the one remaining gap was `.prettierignore`,
      which did not list it — `npm run format` already passed after a
      `sam build` regardless, because Prettier's CLI follows
      `.gitignore` by default, but the entry is now explicit rather
      than resting on that fallback. Verified this session: `npm run
build`, `npm run lint`, `npm test` (131/131 passing, unchanged),
      and `npm run format`, each re-run after a real `sam build`
      populated `.aws-sam/` to confirm the collision stays fixed;
      `sam validate --lint` and `sam build` both run locally against
      the unchanged `template.yaml` (this session had a working AWS
      SAM CLI available) and succeeded. **Not run:** the workflow
      itself — GitHub Actions does not execute on a branch without an
      open pull request, and none was opened this session, so the
      check names above and the workflow's first real run remain
      unproven until then.

- [x] **The `push`-triggered deploy, smoke, and promote workflow, and the on-demand OIDC preflight** (node P2-N012 child D, node P2-N016, task T034) — **stage: development** (docs/classification.md's Workflow declaration, P1: this commit is not yet merged to `main`). `.github/workflows/deploy.yml`: triggers on `push` to `main` only, `permissions: id-token: write, contents: read` and nothing wider, `concurrency: {group: deploy-main, cancel-in-progress: false}` so two quick merges cannot interleave a publish with a promotion. Steps, in order, all in one job: an OIDC preflight (`aws-actions/configure-aws-credentials`, then `aws sts get-caller-identity`) that must pass before anything else runs; `./scripts/deploy.sh` — the one deploy path (I1), invoked with the five repository variables mapped into the environment names it requires exactly as `docs/runbook.md`'s O8 contract specifies, and nothing else in this repository ever calls `sam deploy`; `aws lambda publish-version` + `aws lambda update-alias --name preprod`, logging the published version; `scripts/smoke-test.sh` against the preprod Function URL; and, only reached if that step exits 0, `aws lambda update-alias --name live --function-version <published version>`, logging the version `live` pointed at before and after (G4's evidence). A failed smoke test exits non-zero and nothing after it runs — `live` is left exactly where it was, the run is red, and no separate rollback step exists because none is needed (G5). `.github/workflows/oidc-preflight.yml`: `workflow_dispatch` only, so the owner can run it before merging anything; assumes the deploy role and prints the assumed ARN on success. On failure — in both workflows — the token's own claims (`sub`, `aud`, `repository`, `repository_id`, `repository_owner`, `repository_owner_id`, `ref`) are decoded and printed next to this repository's expected immutable `sub` (owner ID `576567`, repository ID `1347863895` — public identifiers, not secrets), so a trust-policy mismatch is visible on one screen instead of AWS's bare, condition-blind denial. The token itself is never printed: requested with `curl` straight into a shell variable (never a file, never an artifact), decoded via Node fed only through environment variables (never a command-line argument, so it never appears in a process listing), and masked with `::add-mask::` immediately after extraction, before any further command runs. `scripts/smoke-test.sh` (new): three checks against a given Function URL, normalizing either `$ENDPOINT` (no trailing slash) or `$PREPROD_ENDPOINT` (a Function URL's own trailing slash) — `GET /health` returns 200; `tools/list` carries all six tools; a full `plan_lease_acquire`/`plan_lease_release` cycle. Each failure prints `SMOKE FAILURE` naming the check and exits 1. The bearer token is read from Secrets Manager at run time via the AWS CLI (`aws secretsmanager get-secret-value`) and masked the same way the OIDC token is — no new Actions secret (I6). No npm dependency added anywhere (R14): `curl`, the AWS CLI (already a prerequisite), and Node's own built-ins only — confirmed against the real tool schemas in `src/planWriteTools.ts` (`structuredContent.token`, `structuredContent.released === true`) and exercised against the real `tools/list` response from a live local server this session, not merely assumed. `docs/deploy-role-permissions.md`: the trust-policy section's `sub` was wrong — it reasoned this repository predates GitHub's immutable-subject-claims cutoff (2026-07-15) and so needed only the plain form; the repository was actually created 2026-08-26, _after_ that cutoff, so immutable claims are mandatory. Corrected to the immutable form, cited to GitHub's OIDC-in-AWS guide (re-read 2026-09-02) and its two-syntax distinction, with the original reasoning marked wrong and dated rather than silently overwritten (K-011) — a reader who already applied the old plain-form JSON at O7 needs to know it changed and why. `docs/classification.md`: `Workflow: none declared` replaced with decision 1's text, copied verbatim from the p2-n012 plan. Checked this Backlog against that declaration's default rule (`checked ⇒ live, unchecked ⇒ development`, P1) and found one entry that disagreed with certainty a session can establish (not yet merged to `main`, checkable from git, rather than guessed from AWS state no session can read): node P2-N015's entry above now carries an explicit `stage: development` marker; T033's and this entry's own docs-only-or-CI-only changes carry no deployable Lambda version at all, so the rule does not apply to them and neither needed a marker. `docs/runbook.md` gained: a rollback procedure (repoint `live` back with the same `aws lambda update-alias` command the promote step uses, given the prior version number from the workflow run's own logged "before" value); a smoke-test-failure procedure (what a red run means, that `live` is already untouched, and how to re-run `scripts/smoke-test.sh` by hand against either URL); how to run the OIDC preflight workflow (`workflow_dispatch`, from the Actions tab or `gh workflow run`); and the sixth O8 repository variable, `AWS_DEPLOY_ROLE_ARN` (see the Upcoming item above — an owner action outside the original O7–O10 list, found while building this workflow, not executed silently). Every human action `docs/runbook.md` now names for this pipeline is one of O7–O10 plus the one addition just named; none was found to be missing from that list otherwise. Validated this session: both workflow files parse as YAML; every embedded shell block passes `bash -n`; every embedded Node snippet was extracted and run against synthetic and real (local-server-sourced) JSON, including a synthetic JWT carrying this repository's real expected claims, and produced the exact "MATCH"/claims-table output described above; `scripts/smoke-test.sh` passes `bash -n` and its Node snippets were likewise exercised against real response shapes from a locally run `npm run dev` instance and against the pre-existing test suite's own assertions (`test/httpApp.test.ts`); `npm run lint`, `npm run format`, and `npm test` (167/167, unchanged) all pass. **Not verified, and cannot be from any dispatched session (no session holds AWS credentials — K-011)**: literally everything about the pipeline's behavior against real AWS — whether OIDC assumption actually succeeds, whether the deploy step's `sam deploy` invocation succeeds against the real stack, whether the smoke test's three checks actually pass against a real preprod Function URL, whether the promote step's alias repoint actually reaches production, the pipeline's own end-to-end duration (G6), and the OIDC preflight's actual output in either the success or failure case. This is the first CI deploy itself (O9) and is the gate demonstration the owner watches, not something this task could perform.
- [x] **G6: record the first green run's numbers, and the G5 demonstration outcome (node P2-N016, task T037)** — `docs/runbook.md`'s "The deploy, smoke, and promote pipeline" table now carries the real values from the first green run, `34045920168` (commit `dc38cdd`, 14 steps, `2026-09-06T16:35:10Z`–`2026-09-06T16:36:50Z`, 1m40s wall clock): the preprod Function URL (`https://7bs53qofvgs7frwn64wd5u6egq0zkybx.lambda-url.us-west-2.on.aws`) and the end-to-end duration, plus a quote of the promote step's before/after log line (`live currently points at version 1.` / `live now points at version 2 (promoted from 1).`) as the recorded evidence that I4 held on this run. Added a new "G5 demonstration outcome" section naming the merge order this task's other branch depends on (`p2-n016-g5-deliberate-smoke-failure` first, this branch second — this branch's own `scripts/smoke-test.sh` needs no revert commit, since it was cut directly from `main` and never carried that branch's one-line change; confirmed identical to `main`'s copy) and a clearly marked placeholder for the demonstration run's actual outcome, left for the owner to fill in once that run has happened rather than invented here. No script, template, or workflow file touched on this branch. `npm test` (171/171) and `npm run format` pass.

- [x] **Fix: CI's first deploy blocked on `cloudformation:CreateChangeSet` on the SAM transform (docs-only, node P2-N016, task T035, K-011)** — the first CI deploy (O9) failed before touching any stack resource: `AccessDenied` on `cloudformation:CreateChangeSet` against `arn:aws:cloudformation:<REGION>:aws:transform/Serverless-2016-10-31`, the `Serverless-2016-10-31` transform `template.yaml`'s `Transform:` line invokes. `docs/deploy-role-permissions.md`'s policy never granted it because its stated method — derived "resource by resource" from `template.yaml`'s `Resources:` block — never visits the transform: it is named once, above `Resources:` entirely, and processes the template into the resources that get declared rather than being declared itself, a different cause from the document's other flagged gaps (which each considered a real resource and reasoned about incomplete AWS documentation for it). Added a new `CloudFormationSamTransform` statement granting `cloudformation:CreateChangeSet` on `arn:aws:cloudformation:*:aws:transform/Serverless-2016-10-31` — a literal `aws` account position (CloudFormation's own ARN for a transform it owns, not this account's) and a literal region wildcard (the ARN is regional; the owner applied the wildcard deliberately so a future region change cannot reproduce this outage) — both exceptions to this document's usual `<ACCOUNT_ID>`/`<REGION>` placeholder convention, called out so neither is "corrected" back to a placeholder later. Checked both the AWS Service Authorization Reference's CloudFormation actions/resource-type tables and the SAM developer guide's permissions page (both already cited in this document) for the requirement in advance and found it in neither — the grant rests on the runtime error's own evidence, flagged as such rather than presented as sourced the way the rest of the policy is. The gap is marked and dated in `docs/deploy-role-permissions.md` (K-011) rather than silently patched. `docs/runbook.md` gained a Troubleshooting entry matching this exact error text to the fix. Checked the rest of the policy for the same class of gap — a fresh read of `template.yaml` for any other resource that participates in a deploy without being a declared `Resources:` entry — and found none: every other resource a deploy touches (the two DynamoDB tables, the two Lambda aliases, the Function URL and its invoke permissions, the HTTP API and its integration/routes, the two secrets' dynamic references, `McpFunction`'s implicit execution role) is either a declared resource already covered or one of the document's own already-flagged separate cases (the SAM-managed artifact-bucket stack, `GetTemplateSummary`, and the API Gateway Management V2 authoring actions); no other permission was added. No `scripts/deploy.sh` or `template.yaml` change.
- [x] **Two defects from the first real pipeline run: the preprod Function URL's 403, and `live` unsafely pinnable to `$LATEST`** (node P2-N012 child D rework, node P2-N016, task T036) — **stage: development** (docs/classification.md's Workflow declaration, P1: this commit is not yet merged to `main`). Defect 1 (403 on preprod's `/health`, `x-amzn-ErrorType: AccessDeniedException` — Lambda's own authorization layer, not the app): `template.yaml`'s `PreprodFunctionUrlInvokePermission` granted only `lambda:InvokeFunctionUrl`; AWS's function-URL auth documentation (read 2026-09-06) states a `NONE`-auth URL created via CloudFormation directly (not console/plain-SAM-sugar) needs a second, separate resource-policy statement granting `lambda:InvokeFunction`, gated on the `lambda:InvokedViaFunctionUrl` context key, not `lambda:FunctionUrlAuthType` again — added as a new `PreprodFunctionUrlInvokeFunctionPermission` resource, both statements scoped to `!Ref PreprodAlias`. An assumption behind this task's own brief — that `AWS::Lambda::Permission` has no CloudFormation property for `lambda:InvokedViaFunctionUrl` — was checked against the live CloudFormation Resource and Property Types Reference (read 2026-09-06) and found wrong: `InvokedViaFunctionUrl` (Boolean) is a first-class property, so the added statement reproduces AWS's own documented default NONE-auth policy exactly, not an approximation of it (`sam validate --lint` accepts the property; a real Function URL call is what only a live run can confirm). Defect 2 (production served the untested merge that triggered the run; the smoke test failed and the promote step never ran, but `live` moved anyway): root cause was `live` bootstrapped to `$LATEST`, a mutable qualifier — `scripts/deploy.sh`'s read-back correctly declared no _template_ change, but `live` began serving newly deployed code the instant `sam deploy` updated the function, before any smoke test ran. Fix: `scripts/deploy.sh` now refuses to deploy (before invoking `sam` at all) whenever an already-existing stack's `live` alias is found at `$LATEST`, or when reading it back fails outright — the only case still falling through to `$LATEST` is a genuinely new stack (`describe-stacks` itself errors); four new tests (`test/deployScriptLivePinning.test.ts`, real fake-`aws`/fake-`sam` executables on `PATH`, no AWS credentials involved) cover all four states. `template.yaml`'s `LiveVersion` parameter lost its `Default: "$LATEST"` — that default was reasoned harmless on the theory that it matched what a stack with nothing ever promoted was already serving, which missed that the default is only ever consulted when something bypasses `scripts/deploy.sh` (a bare `sam deploy` without `--parameter-overrides LiveVersion=...`), which is exactly the accidental-production-deploy path defect 2 is about, one layer up; `AllowedPattern` still admits `$LATEST` because `scripts/deploy.sh` itself must still be able to pass it explicitly for a genuine first-ever deploy. `docs/runbook.md`'s claim that a first deploy's `$LATEST` bootstrap is harmless was wrong and is now marked and dated rather than silently rewritten (K-011), with a new "One-time owner bootstrap" section giving the exact `publish-version`/`update-alias` commands (region and function-name placeholders only — no account ID needed, so none appears, per S-001/S-002) for the owner to run once, by hand, before the next deploy, plus two new Troubleshooting entries for the 403 signature and the fail-closed refusal. `scripts/smoke-test.sh`'s check 1 now also prints the `x-amzn-ErrorType` header on a 403, diagnostic only, no change to its pass/fail logic. Swept `template.yaml`, both workflow files, and `scripts/smoke-test.sh` for the same class of defect (a mutable qualifier, default, or unpinned reference letting an ordinary deploy silently change what production serves) and found nothing else: `preprod`/`PreprodVersion` is deliberately mutable and stays that way (task instruction, unchanged); every GitHub Actions `uses:` line in both workflow files already pins a full commit SHA, not a floating tag; the production HTTP API integration is already bound explicitly to `LiveAlias`, not `McpFunction`'s bare `Events:` sugar (node P2-N015's own prior finding). Validated this session: `npm run build`, `npm run lint`, `npm run format`, `npm test` (171/171 — 167 prior plus 4 new), `bash -n` on both changed scripts, `sam validate --lint`, and a real (uncredentialed) `sam build` all pass; both workflow files still parse as YAML (neither was edited — reviewed and found to need no change, since `scripts/deploy.sh`'s own non-zero exit already stops `.github/workflows/deploy.yml`'s job before publish/smoke/promote). **Not verified, and cannot be from any dispatched session (no AWS credentials — K-011)**: whether the corrected Function URL permission actually clears the real 403; whether `scripts/deploy.sh`'s refusal actually fires against a real stack whose `live` is really at `$LATEST`; whether a template `Default`-less `LiveVersion` actually produces CloudFormation's "must have values" error on a bare `sam deploy` (standard, well-documented CloudFormation behavior for a `String` parameter with no `Default`, but unproven here); and the owner's one-time bootstrap has not been run against the real stack.

- [x] **G5 demonstration: a deliberately failing smoke check, once (node P2-N016, task T037)** — one line changed in `scripts/smoke-test.sh`'s check 1 (`if [ "$HEALTH_STATUS" != "200" ]` → `!= "204"`, carrying an inline comment naming this branch, task T037, and "REVERT IMMEDIATELY"), so check 1 fails deterministically against the real preprod `/health` (which returns 200, never 204) before checks 2 or 3 ever run — no lease is acquired against the preprod table during this demonstration, and the service, the template, and the deploy sequence are all untouched; the property under test is decision 7's requirement that a failing smoke check goes red and is reverted rather than promoting a knowingly broken version (G5), not the service itself. Proved locally, without AWS: `bash -n scripts/smoke-test.sh` passes; against a local `npm run dev` instance (with a fake `aws` executable placed on `PATH` standing in only for the one `secretsmanager get-secret-value` call the script makes before check 1 — no real AWS credentials are available in this environment) the modified script fails at check 1/3 exactly as expected and exits before check 2/3 or check 3/3 ever runs, while the unmodified script (`origin/main`'s copy, run side by side against the same local server) passes both check 1/3 and check 2/3. Check 3/3 could not be proved to pass locally either way — the local dev server has no `LEASE_TABLE_NAME` and so no real DynamoDB-backed lease to acquire, a limitation of this environment unrelated to this branch's one-line change, and true of the unmodified script run the same way. `npm test` (171/171, unchanged) and `npm run format` both pass; no TypeScript, template, or workflow file touched. This branch is deliberately left unreverted — the revert (a no-op here, since it branches from `main`, which never had this change), the recorded numbers (G6), and the record of this demonstration's actual (red) run once the owner triggers it are node P2-N016 task T037's second branch, `p2-n016-g6-recorded-numbers`.

- [x] **Degrade to git-only, and enlistment documentation** (chunk 1
      child E, node P2-N011, `done` 2026-09-07) — the work shipped in
      the coordinating repository: its `docs/process/enlistment.md`
      takes a repository from not enlisted to enlisted and states the
      fallback rule, and the R12 exercise ran on both surfaces and both
      failure modes, closing R12 (the coordinating repository's Risk
      register holds the evidence). This repository's
      `docs/mcp-enlistment.md` keeps the template the coordinating
      repository's checked-in `.mcp.json` follows. Moved here from
      Upcoming on 2026-10-29 (task T051), where it had stayed after the
      node closed.

- [x] **Deploy-on-merge CI for this repository** (node P2-N012,
      `done`, with its children P2-N013 to P2-N016) — pull-request
      checks (`.github/workflows/checks.yml`, node P2-N014: `npm run
build`, `npm run lint`, `npm test`, `sam validate --lint`) and the
      `push`-to-`main` workflow that publishes a Lambda version behind
      the `preprod` alias, smoke-tests it, and promotes it by
      repointing `live` (`.github/workflows/deploy.yml`, node P2-N016).
      The entries above for nodes P2-N014, P2-N015 and P2-N016 say
      what each shipped. `npm run format` still runs locally only; it
      is not one of the four required checks. Moved here from Upcoming
      on 2026-10-29 (task T051), where it had stayed after the node
      closed.

- [x] **A full end-to-end write-path exercise against the deployed
      service** (node P2-N010 follow-up, `done` with the node on
      2026-09-01) — the chunk 1 gate demonstration ran against the
      deployed service on 2026-09-01: `plan_update` returned the exact
      edit for a real transition in the coordinating repository's
      register, a session applied it in an ordinary commit
      (project-orchestrator `e9ae6e4`), and `plan_confirm` confirmed
      it. Lease release then failed on the reserved-word defect; the
      rework above fixed it, and after the redeploy a
      `plan_lease_acquire` then `plan_lease_release` against the live
      service released cleanly (the coordinating repository's run
      journal, 2026-09-01). No single uninterrupted round trip after
      the fix is recorded. Moved here from Upcoming on 2026-10-29
      (task T051), where it had stayed after the node closed.

- [x] **A repository variable for the deploy role's ARN** (found while
      building node P2-N016, task T034) — both workflows read the
      deploy role's ARN from the repository variable
      `AWS_DEPLOY_ROLE_ARN` (`docs/runbook.md`'s O8 table), since
      S-001 keeps the account ID out of every authored file. The owner
      action to create it is done: the deploy workflow's first green
      run, `34045920168` on 2026-09-06 (the G6 entry above), assumed
      the role through it. Moved here from Upcoming on 2026-10-29
      (task T051), where it had stayed after node P2-N016 closed.

- [x] **The web view's first version, task E1: the tree page behind
      sign-in** (node P2-N021, task T094; the specification of P2-N003
      in the coordinating repository, child 1) — built on branch
      `p2-n021-e1-thin-slice`, merged by PR #18 and deployed by deploy
      run `41507069450`, attempt 3, on 2026-11-02. The Hono app
      serves `GET /view/sign-in`, `POST /view/sign-in` and `GET /view`
      (`src/view/`). The tree page lists every node of the coordinating
      repository's Plan register, nested, with stage, hold marker, title
      and note, from one commit: each request resolves its `ref` (or the
      default branch) to a SHA once and reads at that SHA
      (`CommitReader` in `src/planRegister/registerFetcher.ts`). File
      content is cached by SHA and path only. Sign-in exchanges the view
      token (`VIEW_TOKEN`, a Secrets Manager dynamic reference) for a
      30-day signed `HttpOnly` cookie; `/mcp` refuses both. The template
      adds three route keys on `McpIntegration` and the
      `ViewTokenSecretName` parameter; `scripts/deploy.sh` passes it from
      `VIEW_TOKEN_SECRET_NAME`; the deploy workflow maps it from the
      repository variable of that name; the smoke test gains check 4/4.
      `docs/runbook.md`, "The web view", gives owner actions O-view-1 to
      O-view-5. O-view-1 to O-view-4 are done. V19 is met: the deploy's
      run log shows check 4 passing against the preprod Function URL
      (`docs/runbook.md`, O-view-4). V22 is recorded in
      `docs/runbook.md`, "Latency of the view's pages (V22)", on
      2026-11-03. The tree's E1 row is not measurable, since `live`
      reached task E3's version before any measurement. The sign-in
      page's row is not yet measured. The owner times the sign-in page at
      the demonstration (V30, O-view-5). Moved here from Upcoming on
      2026-11-03.

- [x] **The web view's first version, task E2: the node page and the
      task page** (node P2-N021, task T095; the specification of
      P2-N003 in the coordinating repository, child 1) — built on
      branch `p2-n021-e2-node-task-pages`, cut from E1's branch, merged
      by PR #19 and deployed by deploy run `41507069450`, attempt 3, on
      2026-11-02. `GET /view/node/<node ID>` shows the
      node's stage (with the date of its latest `gate-crossed` or
      `accepted` journal event, labelled telemetry), the first paragraph
      of its linked plan's _Outcome_ section ("the plan has no Outcome
      section", or "no plan linked", decision 14), its register note
      with node IDs linked, the nodes whose notes name it, its documents
      (or the nearest ancestor's, labelled), and every task a Cost log
      row or journal event names with it, in task-number order;
      Resources and the edge dependencies wait for task E3.
      `GET /view/task/<task ID>` shows the task's Cost log row, its
      journal events in file order, and a link to its node; an unknown
      ID answers `404` naming the ID and the SHA. Every read is pinned
      to the page's one SHA. Both files are read through
      `src/planRegister/vendored/cost-log-and-journal.ts`, vendored by
      the generator from the coordinating repository (RU-012).
      `GithubAppRegisterFetcher` reads a file above the contents
      endpoint's 1 MB base64 limit again with the raw media type, in
      full, and refuses one above 100 MB, or a short raw read, by name
      and size. The template adds two route keys on `McpIntegration`.
      V22 is recorded in `docs/runbook.md` on 2026-11-03. The task
      page's row is measured. The node page's E2 row is not measurable,
      since `live` reached task E3's version before any measurement.
      Moved here from Upcoming on 2026-11-03.

- [x] **The web view's first version, task E3: the Project model's
      renderings, resources and edge dependencies** (node P2-N021, task
      T096; the specification of P2-N003 in the coordinating repository,
      child 1) — built on branch `p2-n021-e3-model-parser`, cut from
      `main` at `4b441c0`, merged by PR #20 and deployed by deploy run
      `41507069450`, attempt 3, on 2026-11-02. The tree page and
      the node page read `docs/project-model.md` at the page's SHA,
      parsed by `src/planRegister/vendored/project-model.ts`, vendored by
      the generator from the coordinating repository (RU-012, decision
      7). Beside the tree: the implementation map and the list of what
      is next, by the Project model type's procedures
      (`src/view/modelRenderings.ts`). The node page adds the nodes
      linked by recorded edges to "depends on" and "needed by", and
      fills Resources with the entries whose edge lines name the node
      (`src/view/projectModel.ts`). Where a procedure cannot finish, the
      page marks the item not computable, naming the file, the line and
      the missing input, in decision 11's three cases. V22 is
      recorded in `docs/runbook.md` on 2026-11-03: both E3 rows are
      measured. Moved here from Upcoming on 2026-11-03.

- [x] **Web view UX refinement, iteration 1: preview and screenshot
      tooling** (node P2-N023, `ux-01-preview-tooling`) — with
      `VIEW_FIXTURE_DIR` set, `npm run dev` serves the view's pages from
      a fixture directory at a fixed pretend SHA
      (`src/view/fixtureReader.ts`); `npm run view:preview` serves the
      2da1843 test fixtures, and `npm run view:shots` writes phone- and
      desktop-width screenshots of the tree page, the node page for
      P2-N021 and the task page for T094 to `src/view/preview/shots/`,
      committed so pull request bodies can show them. Sign-in is
      unchanged and the production path does not read the variable
      (`test/viewFixtureReader.test.ts`). Merged in
      majodali/project-orchestrator-service#23 and
      majodali/project-orchestrator-service#24 and promoted to
      `live` on 2026-11-03. Moved here from Upcoming on 2026-11-03.

- [x] **Web view UX refinement, iteration 2: a polished, foldable
      tree** (node P2-N023, `ux-02`) — the pages gain cards, borders
      and table-style field lists; the tree folds, each row leads with
      the node's title and an icon for its aggregate status; the
      Project model's resources sit in the tree under the node that
      places them (`src/view/treeModel.ts`), and the separate
      implementation map and list of what is next leave the tree page,
      by the owner's rules of 2026-11-03.
      Merged in majodali/project-orchestrator-service#25 and promoted to
      `live` on 2026-11-03. Moved here from Upcoming on 2026-11-03.

- [x] **The view's browser checks in the pull-request checks** (node
      P5-N031, task T430) — three hand-run checks of the view against
      a real browser (`ownerActionsCheck.ts`, `selfUpdateCheck.ts`,
      `dependencyHighlightCheck.ts`, all under `src/view/preview/`)
      ran only by hand before this node; `npm test`'s fakes never
      execute the DOM behaviour they check. A new `Browser checks` job
      in `.github/workflows/checks.yml` now runs all three on every
      pull request, through a new `npm run view:browser-checks`
      (`src/view/preview/runBrowserChecks.ts`), which discovers them
      by a stated rule — every file directly in `src/view/preview/`
      named `*Check.ts` — so a new check named this way needs no
      workflow edit (`test/browserChecksWorkflow.test.ts` checks the
      rule against the real directory and the job's wiring). The job
      carries the workflow's existing `permissions: contents: read`
      with no OIDC addition. `playwright` is added as a dev-only
      dependency (R14: CI has no pre-installed browser the way a
      Claude Code session does) — `npm install` added only
      `playwright` and `playwright-core`, both `"dev": true`; nothing
      in `src/lambda.ts`'s import graph reaches `src/view/preview/` or
      `playwright`, so nothing reaches the deployed bundle.
      `docs/runbook.md`'s required-checks list gains the job, with the
      same owner-timing caveat `Format`'s own addition carries (the
      owner adds it to branch protection only once every open pull
      request carries it). Criterion 3 (the job failing, and passing,
      both runs named) was demonstrated on this pull request itself,
      not simulated: a deliberate one-line disabling of
      `appScript.ts`'s `highlightDependencies(id)` call, reverted the
      next commit. Three real runs on
      majodali/project-orchestrator-service#91: green (d3af3e9, cache
      miss, 1m41s, run 46754684213 job 143026912671), red (c7810f1,
      the deliberate break, cache hit, 53s, run 46755216500 job
      143028789465), green again (d5bd465, the revert, cache hit,
      3m01s, run 46755562940 job 143030025506) — each at
      `https://github.com/majodali/project-orchestrator-service/actions/runs/<run>/job/<job>`.
      The third run's 3m01s came almost entirely from one step,
      `npx playwright install-deps chromium` (2m24s of it, against 11s
      for the same step on the second run) — `actions/cache`'s browser
      cache hit correctly skipped the download both times; the
      variance is apt's package-index refresh on GitHub's shared
      runners, not this job's own design, but it does cross the
      criterion's "about three minutes" figure once in three runs.
      Raised as an open decision rather than decided here (criterion 4
      says a figure over budget is an ask): accept the variance, or
      move the job onto a Playwright-maintained Docker image
      (`mcr.microsoft.com/playwright`, which bundles Chromium and its
      system libraries, removing the apt step and its variance
      entirely) at the cost of a pinned container image to track.
      Verified this session: `npm run build`, `npm run lint`,
      `npm run format`, `npm test` (559/559, 9 new) all pass; all
      three checks ran locally too, against a Chromium this session
      installed for the purpose (`npx playwright install chromium`,
      into this devDependency's own cache, not the session's
      pre-installed copy). **Not verified**: `sam validate --lint` —
      no `sam` CLI in this session; unaffected by this change (no
      `template.yaml` edit), and it passed on all three of this pull
      request's real runs. The owner's branch-protection addition
      (criterion 6) is deliberately not done — it waits on every open
      pull request carrying the job.

- [x] **The bare `/mcp` endpoint path retired** (node P2-N059) — closes
      the compatibility P2-N054 kept: the route serving the project
      list's first entry with no project segment is gone from
      `src/httpApp.ts`. The bare `/mcp` still requires the bearer
      token, then refuses with 404, naming that a project path is
      required — never a token, never another project.
      `scripts/smoke-test.sh` now calls `/mcp/${MCP_PROJECT}`, a new
      required environment variable, set to
      `majodali/project-orchestrator` in
      `.github/workflows/deploy.yml`'s smoke-test step.
      `docs/mcp-enlistment.template.json`, `docs/mcp-enlistment.md`,
      `docs/runbook.md`, `README.md`, `template.yaml` and
      `scripts/deploy.sh` move their project-path examples off the
      retired bare path. Every test that called the bare path as a
      stand-in for the single configured project now calls
      `/mcp/majodali/project-orchestrator` explicitly; `test/httpApp.test.ts`
      gains coverage for the refusal itself. Companion fix in the
      coordinating repository, majodali/project-orchestrator#186:
      its own `.mcp.json` was the one remaining enlisted file still
      naming the bare path (criterion 4). Verified this session:
      `npm run build`, `npm test` (943/943), `npm run lint` and
      `npm run format` all pass; manually checked against
      `npm run dev` that the bare path 401s with no token and 404s
      with one, and that `/mcp/majodali/project-orchestrator` answers 200. **Not verified**: criterion 3's four smoke-test checks
      against the deployed commit, and criterion 5, the owner merging
      majodali/project-orchestrator-service#128 and
      majodali/project-orchestrator#186 and the resulting deploy —
      owner actions this session cannot perform.

- [x] **A write check in the deploy, criterion 4** (node P2-N025 child
      C2, node P2-N134, task T775) — `scripts/smoke-test.sh` gains
      check 5: `task_open` (step `plan`) then `task_close` (status
      `stale`) against `P1-N002` ("Fixture leaf for a write", at stage
      `identified` in the real fixture, docs/runbook.md), the fixture
      project majodali/orchestrator-preview's own node for exactly this
      check — a `stale` close advances no node, so the fixture
      converges back but for the task record and two journal lines
      (RU-013: the check names the node and the step it expects and
      fails naming both when the fixture does not offer them). The
      node and step are literals in the script, not a new required
      environment variable: a fact about the fixture's own content,
      unlike `MCP_PROJECTS`, which already needs
      `majodali/orchestrator-preview` for the endpoint path check 5
      calls to exist (owner action O-N025-2, already done — the node
      started itself, D204). No `.github/workflows/deploy.yml` change:
      check 5 runs inside `scripts/smoke-test.sh`, already the step
      before "Promote — repoint live" and already failing the run on
      any non-zero exit, so criterion 4's "a failure stops the
      promotion" holds with no further wiring. Two new tests:
      `test/smokeTestWriteCheck.test.ts` (`test/support/smokeWriteServer.ts`,
      a real `createApp()` over a fake repository standing in for the
      fixture) proves the pass case, that running the check twice
      converges the fixture back, and the failure case (RU-013) when
      the fixture's node is moved off `plan`; `test/support/smokeServer.ts`
      (check 4's own fixture) gained the same node and `MCP_PROJECTS`
      entry so it still serves all five checks end to end, and its
      assertions naming the check number and "four" checks were
      corrected to "4/5" and "five". `docs/runbook.md`'s two generic
      descriptions of the smoke test ("Running the smoke test by
      hand", "Smoke-test failure") were updated from four checks to
      five; its historical run records (G5, G6) were left as the
      record of what a three-check script did at the time. Verified
      this session: `npm run build`, `npm run lint`, `npm run format`,
      `npm test` (1215/1215: 1211 passed, 4 pre-existing skips
      unchanged, 4 new) all pass.
      **Criterion 5 — not yet proven.** That needs two real Deploy runs
      on `main` and a revert (D264): this pull request's own run
      (green, once merged); a second, deliberate pull request pointing
      check 5 at a project this deployment does not serve (red at the
      smoke step, `live` unmoved); a third reverting it — the same
      shape node P2-N016's G5 demonstration used
      (`p2-n016-g5-deliberate-smoke-failure`/`p2-n016-g6-recorded-numbers`,
      above). Not performed here: it needs this change on `main`
      first, which only the service's merge, after verification, can
      do.

## Upcoming

- [ ] **Web view UX refinement, iteration 3: task tables, gates and a
      problems section** (node P2-N023, `ux-03`) — the node page's
      Tasks field becomes a table of each task's Cost log row with its
      notes beneath, whitespace kept, opening to the task's journal
      events; a gated node shows its gate on its own line in the tree,
      linked to a new Gate field on its node page; the tree's
      resources drop an empty date and show building in its own
      colour; a problems section at the bottom of the tree page lists
      unplaced resources and anything else that did not read as
      expected; the fold triangles double in size.
- [ ] **Declare the multi-repo relationship formally** — replace this
      repository's prose statement of its coordinating repository (this
      Backlog entry and `docs/classification.md` § Coordinating
      repository) with a Classification field once the methodology's
      multi-repo update lands (tracked in the coordinating repository's
      Backlog).
- [ ] **Measure `plan_read`'s cold and warm latency by `docs/runbook.md`
      Step 8** (node P2-N009 follow-up) — owner action O3 was completed
      on 2026-08-30, and a real session then read P2 nodes and their
      stages through the deployed endpoint (the coordinating
      repository's Backlog, node P2-N009's entry), so that criterion is
      met. No figure from Step 8's `plan_read` timing has been recorded,
      so both rows in its table read not yet measured. A warm figure of 0.82–0.94 s
      over three calls was observed on 2026-08-30 through a session's
      MCP client, not by Step 8's procedure; no cold figure exists. Run
      Step 8, record both figures in its table, and revisit the
      `template.yaml` `Timeout: 20` figure and the 30000 ms `.mcp.json`
      timeout against them. Needs the deployed endpoint and
      `MCP_AUTH_TOKEN`.
- [ ] **Record the stack's running cost** (found 2026-10-29 by the
      service review, task T051) — `docs/runbook.md`'s "Running cost"
      section says the figure is unmeasured, and until now no Backlog
      entry carried it. Read the AWS Cost Explorer figure for this
      stack after a full billing period and record it there. Needs AWS
      billing access, which no dispatched session holds.
- [ ] **Keep `test/fixtures/plan-register.sample.md` current, or stop
      needing to** (node P2-N009 follow-up) — the round-trip test
      fixture is a byte-for-byte copy of the coordinating repository's
      `docs/plan-register.md` taken at implementation time; it will
      drift as that register grows. Either refresh it periodically (a
      one-line `cp` from a coordinating-repository checkout) or, if
      this repository ever gains CI that can reach the coordinating
      repository, fetch it there instead of committing a copy — out of
      scope for a C1 read tool today, worth a look now that this
      repository has CI (node P2-N012, in Completed above). Still stale as of node
      P2-N010 (unchanged this session — refreshing it would touch
      `test/planRegisterParser.test.ts`'s node-count assertions, a
      W-002 question outside this node's scope); it does not exercise
      the write path, since P2-N010's own tests
      (`test/planUpdateGitExercise.test.ts`) build a throwaway fixture
      register of their own instead.
- [ ] **Automate the vendored shared unit's drift check** (node P2-N010
      follow-up, RU-012) — `README.md`'s "The vendored register grammar
      unit, and its drift check" documents the manual
      `sync_shared_unit.ts --check` command; nothing runs it
      automatically today, so `src/planRegister/vendored/` can drift
      from the coordinating repository's canonical copy unnoticed
      between manual runs. Natural fit for this repository's CI (node
      P2-N012, in Completed above) once that CI has network access to
      the coordinating repository.
- [ ] **The false-negative artifact-validation trap, generalized**
      (found while building `test/lambdaBundle.test.ts`, node P2-N010
      rework) — `node -e "import('...')"` against a built ESM bundle is
      not the only environment that hides the CJS-dependency-under-ESM
      failure this rework fixed: a plain `await import(bundlePath)`
      from _inside a Vitest test_ was tried against the unfixed bundle
      while building that test, and it did not throw either —
      Vitest/Vite's own module runner is a second instance of the same
      trap. `test/lambdaBundle.test.ts` avoids it by spawning a real
      `node --input-type=module` subprocess instead, but nothing stops
      a future test from writing the natural-looking, silently-wrong
      `await import(...)` form directly. Worth either: documenting the
      trap prominently enough that it is not rediscovered by outage (a
      start — this Backlog entry, and the doc comment on
      `test/lambdaBundle.test.ts` itself), or building a small shared
      test helper that always spawns a real ESM subprocess for
      built-artifact checks, so the correct form is the easy one. No
      other committed check in this repository validates a built
      artifact today (searched this session; `test/lambda.test.ts`
      imports `src/lambda.ts` — TypeScript source, not a build output),
      so nothing else needs fixing now — but the next Lambda-bundling
      dependency this service adds could reintroduce this exact outage
      if whoever adds it reaches for the natural-looking check instead
      of the correct one.
