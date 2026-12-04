/**
 * A local server for test/smokeTestViewCheck.test.ts: the real
 * `createApp()` over Node HTTP, with a state store over a fake
 * repository, so `scripts/smoke-test.sh` can run all five of its
 * checks without AWS or GitHub. `MCP_PROJECTS` lists this
 * deployment's project first, then the fixture project
 * majodali/orchestrator-preview check 5 writes against (node
 * P2-N134) — both served, in this test harness, by the one fake
 * repository below, which is why its state also carries `P1-N002`,
 * the fixture's own node for exactly that check. Prints `PORT <n>`
 * once listening. Every token it accepts is a fake, read from the
 * environment.
 */

import { serve } from "@hono/node-server";

import { createApp } from "../../src/httpApp.js";
import { StateStore } from "../../src/model/store.js";
import { node, stateJson } from "./states.js";
import { FakeRepository, SHA_A } from "./view.js";

process.env.MCP_PROJECTS ??=
  "majodali/project-orchestrator,majodali/orchestrator-preview";

const STATE_WITH_FIXTURE_NODE = stateJson({
  schema: 0,
  project: "majodali/project-orchestrator",
  nodes: [
    node({
      id: "P1-N001",
      title: "The root of the plan",
      stage: "done",
      done: "2026-10-01",
    }),
    node({
      id: "P1-N002",
      title: "Fixture leaf for a write",
      stage: "identified",
      parent: "P1-N001",
    }),
  ],
  tasks: [],
  decisions: [],
});

const repo = new FakeRepository();
repo.heads.set("main", SHA_A);
repo.setFile(SHA_A, "orchestration/state.json", STATE_WITH_FIXTURE_NODE);

const app = createApp({
  state: { store: new StateStore({ reader: repo, writer: repo }) },
  view: { reader: repo },
});

serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
  console.log(`PORT ${info.port}`);
});
