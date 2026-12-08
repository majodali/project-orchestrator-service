import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  textOf,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The errors page, `GET /view/<owner>/<repo>/errors` (node P2-N266,
 * specification §5): every `service-error` journal line, newest
 * first, each with its time, its place as a link where one exists,
 * its class, its message and its request identifier.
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

function serviceErrorLine(fields: Record<string, unknown>): string {
  return JSON.stringify({
    ts: "2026-10-30T11:00:00Z",
    event: "service-error",
    requestId: null,
    project: "majodali/project-orchestrator",
    place: "watch-check",
    step: "watch-check",
    class: "Error",
    message: "the watch check failed",
    ms: 0,
    sha: null,
    node: null,
    task: null,
    ...fields,
  });
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, html: await res.text() };
}

describe("the errors page", () => {
  it("says there are none when the journal carries no service-error lines", async () => {
    const { res, html } = await get(
      appOver(repoWith(sampleState())),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain("0 errors.");
    expect(html).not.toContain("data-errors");
  });

  it("lists service-error lines newest first, each with its time, class, message and request identifier", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        serviceErrorLine({
          ts: "2026-10-30T10:00:00Z",
          message: "the first error seen",
          requestId: "req-1",
        }),
        serviceErrorLine({
          ts: "2026-10-30T11:00:00Z",
          message: "a later error",
          class: "TypeError",
          requestId: "req-2",
        }),
      ].join("\n") + "\n",
    );
    const { res, html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain("2 errors.");
    const text = textOf(html);
    // Newest first: "a later error" before "the first error seen".
    expect(text.indexOf("a later error")).toBeLessThan(
      text.indexOf("the first error seen"),
    );
    expect(html).toContain("<code>req-1</code>");
    expect(html).toContain("<code>req-2</code>");
    expect(html).toContain("TypeError");
  });

  it("links an entry's place to its node or task when one is named, and shows the tool or route as code otherwise", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        serviceErrorLine({ node: "P1-N002", place: "fire-check" }),
        serviceErrorLine({
          task: "T001",
          node: null,
          place: "idempotency-record",
        }),
        serviceErrorLine({ place: "mcp-dispatch" }),
      ].join("\n") + "\n",
    );
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}/errors`);
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/node/P1-N002"`);
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/task/T001"`);
    expect(html).toContain("<code>mcp-dispatch</code>");
  });

  it("escapes an entry's message", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      serviceErrorLine({ message: "<script>alert(1)</script> & friends" }) +
        "\n",
    );
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}/errors`);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("renders and says so when the journal cannot be read", async () => {
    const repo = repoWith(sampleState());
    const originalRead = repo.readFileAtSha.bind(repo);
    repo.readFileAtSha = async (sha: string, path: string) => {
      if (path.startsWith("orchestration/journal/")) {
        throw new Error("GitHub is unavailable");
      }
      return originalRead(sha, path);
    };
    const { res, html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain("could not be read");
  });

  it("skips a line that is not valid JSON or does not carry the service-error shape", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        "not json at all",
        JSON.stringify({ event: "write-step", step: "read", ms: 1 }),
        serviceErrorLine({}),
      ].join("\n") + "\n",
    );
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}/errors`);
    expect(html).toContain("1 error.");
  });
});

describe("the landing page's 24-hour error count (specification §5)", () => {
  it("links to the errors page, counting only lines within the last 24 hours", async () => {
    const repo = repoWith(sampleState());
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      [
        // Within the last 24 hours of NOW (2026-10-30T12:00:00Z).
        serviceErrorLine({ ts: "2026-10-30T11:00:00Z" }),
        // Older than 24 hours: not counted.
        serviceErrorLine({ ts: "2026-10-25T00:00:00Z" }),
      ].join("\n") + "\n",
    );
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(html).toContain(`data-errors-link>Errors (1)</a>`);
    expect(html).toContain(`href="/view/${OWNER}/${REPO}/errors"`);
  });

  it("shows no count when there are no service-error lines", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState())),
      `/view/${OWNER}/${REPO}`,
    );
    expect(html).toContain(`data-errors-link>Errors</a>`);
  });
});
