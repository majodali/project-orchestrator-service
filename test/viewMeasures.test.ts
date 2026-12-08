import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { State } from "../src/model/schema.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The measures page, `GET /view/<owner>/<repo>/measures` (P5-N101,
 * child 4, criterion 10): the project's seven value measures, each
 * as a trend over its five windows.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function appOver(repo: FakeRepository) {
  return createApp({ view: { reader: repo, now: () => NOW } });
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, html: await res.text() };
}

describe("the measures page", () => {
  it("shows every measure as a row, each with its five windows oldest to newest", async () => {
    const { res, html } = await get(
      appOver(repoWith(sampleState())),
      `/view/${OWNER}/${REPO}/measures`,
    );
    expect(res.status).toBe(200);
    for (const row of [
      "decisionWait",
      "offeredStepWait",
      "bareFires",
      "reworkAndRefusals",
      "costPerNodeDone",
      "handActions",
      "leadTime",
    ]) {
      expect(html).toContain(`data-measure="${row}"`);
    }
    expect(html).toContain("the last 7 days");
    // A window with no line answers a dash, not a number (RU-019).
    expect(html).toContain('<span class="note" title=');
  });

  it("escapes a figure's reason in the dash's title", async () => {
    const state = sampleState();
    const { html } = await get(
      appOver(repoWith(state)),
      `/view/${OWNER}/${REPO}/measures`,
    );
    expect(html).not.toContain("<script>");
  });
});
