/**
 * A local server for test/smokeTestWriteCheck.test.ts: the real
 * `createApp()` over Node HTTP, over a fake repository standing in
 * for the fixture project majodali/orchestrator-preview (D150), with
 * its own node for exactly this check, `P1-N002` ("Fixture leaf for a
 * write"), at stage `identified` as it is in the real fixture
 * (docs/runbook.md). `scripts/smoke-test.sh` can then run all five of
 * its checks with no AWS or GitHub. Prints `PORT <n>` once listening.
 * Every token it accepts is a fake, read from the environment.
 */

import { serve } from "@hono/node-server";

import { createApp } from "../../src/httpApp.js";
import { StateStore } from "../../src/model/store.js";
import { node, stateJson } from "./states.js";
import { FakeRepository, SHA_A } from "./view.js";

const OWNER = "majodali";
const REPO = "orchestrator-preview";
process.env.MCP_PROJECT ??= `${OWNER}/${REPO}`;

/** Test-only (test/smokeTestWriteCheck.test.ts): lets a test put
 * `P1-N002` at a stage that does not offer `plan`, to exercise the
 * check's own failure path (RU-013). Defaults to the real fixture's
 * own stage (docs/runbook.md). */
const FIXTURE_NODE_STAGE = (process.env.FIXTURE_NODE_STAGE ??
  "identified") as Parameters<typeof node>[0]["stage"];

const FIXTURE_STATE = stateJson({
  schema: 0,
  project: `${OWNER}/${REPO}`,
  nodes: [
    node({
      id: "P1-N001",
      title: "Fixture line of work",
      stage: "broken-down",
    }),
    node({
      id: "P1-N002",
      title: "Fixture leaf for a write",
      stage: FIXTURE_NODE_STAGE,
      parent: "P1-N001",
    }),
  ],
  tasks: [],
  decisions: [],
});

const repo = new FakeRepository(OWNER, REPO);
repo.heads.set("main", SHA_A);
repo.setFile(SHA_A, "orchestration/state.json", FIXTURE_STATE);

const app = createApp({
  state: { store: new StateStore({ reader: repo, writer: repo }) },
  view: { reader: repo },
});

serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
  console.log(`PORT ${info.port}`);
});
