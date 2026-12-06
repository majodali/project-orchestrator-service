/**
 * A local server for test/smokeTestViewCheck.test.ts: the real
 * `createApp()` over Node HTTP, with a state store over a fake
 * repository, so `scripts/smoke-test.sh` can run all five of its
 * checks without AWS or GitHub. Prints `PORT <n>` once listening.
 * Every token it accepts is a fake, read from the environment. Carries
 * its own state rather than the shared `MINIMAL_STATE` (other tests
 * depend on that one staying a single node): P1-N001, and P1-N002,
 * "Fixture leaf for a write" (docs/runbook.md, "Criterion 11, second
 * half"), `identified` and offering `plan`, for check 5 (node
 * P2-N134) to exercise.
 */

import { serve } from "@hono/node-server";

import { createApp } from "../../src/httpApp.js";
import { StateStore } from "../../src/model/store.js";
import { node, stateJson } from "./states.js";
import { FakeRepository, SHA_A } from "./view.js";

process.env.MCP_PROJECT ??= "majodali/project-orchestrator";

const repo = new FakeRepository();
repo.heads.set("main", SHA_A);
repo.setFile(
  SHA_A,
  "orchestration/state.json",
  stateJson({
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
        outcome: null,
      }),
    ],
    tasks: [],
    decisions: [],
  }),
);

const app = createApp({
  state: { store: new StateStore({ reader: repo, writer: repo }) },
  view: { reader: repo },
});

serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
  console.log(`PORT ${info.port}`);
});
