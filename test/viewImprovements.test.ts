import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { ImprovementEntry, State } from "../src/model/schema.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  attributeText,
  textOf,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The improvement list page, `GET /view/<owner>/<repo>/improvements`
 * (P5-N111, criterion 5): the project's open entries, newest first,
 * each with its place as a link, its source and text.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function appOver(repo: FakeRepository) {
  return createApp({ view: { reader: repo, now: () => NOW } });
}

function entry(partial: Partial<ImprovementEntry>): ImprovementEntry {
  return {
    id: "IE-1",
    at: "2026-12-07T00:00:00Z",
    source: "owner",
    by: "the owner, in the view",
    place: { node: "P1-N002" },
    text: "An entry.",
    ...partial,
  };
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

describe("the improvement list page", () => {
  it("says there are none when the state file carries no improvements", async () => {
    const { res, html } = await get(
      appOver(repoWith(sampleState())),
      `/view/${OWNER}/${REPO}/improvements`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain("0 open entries.");
    expect(html).not.toContain("data-improvements");
  });

  it("lists open entries newest first, each with its place linked, its source and text", async () => {
    const state = sampleState();
    state.improvements = [
      entry({
        id: "IE-1",
        place: { node: "P1-N002" },
        source: "owner",
        text: "The first entry seen.",
      }),
      entry({
        id: "IE-2",
        place: { tool: "fire" },
        source: "service",
        by: "the service",
        text: "A bare fire.",
      }),
    ];
    const { res, html } = await get(
      appOver(repoWith(state)),
      `/view/${OWNER}/${REPO}/improvements`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain("2 open entries.");
    const ids = [...html.matchAll(/data-improvement="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(ids).toEqual(["IE-2", "IE-1"]);
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/node/P1-N002"`);
    expect(html).toContain("<code>fire</code>");
    expect(textOf(html)).toContain("The first entry seen.");
    expect(textOf(html)).toContain("A bare fire.");
    expect(attributeText(html, "data-improvement-source")).toBe("service");
  });

  it("carries its own notice control, its place the improvement list page itself (P5-N112)", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState())),
      `/view/${OWNER}/${REPO}/improvements`,
    );
    expect(html).toContain(
      `data-page-notice="/view/${OWNER}/${REPO}/improvements"`,
    );
    expect(html).toContain(
      `action="/view/${OWNER}/${REPO}/improvements/notice"`,
    );
  });

  it("escapes an entry's text", async () => {
    const state = sampleState();
    state.improvements = [
      entry({ text: "<script>alert(1)</script> & friends" }),
    ];
    const { html } = await get(
      appOver(repoWith(state)),
      `/view/${OWNER}/${REPO}/improvements`,
    );
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });
});
