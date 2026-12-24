import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import type {
  LogEventsClient,
  RawLogEvent,
} from "../src/model/killedRequests.js";
import type { ViewOptions } from "../src/view/routes.js";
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

function appOver(repo: FakeRepository, view: Partial<ViewOptions> = {}) {
  return createApp({
    view: { reader: repo, now: () => NOW, ...view },
  });
}

function fakeLogEventsClient(events: readonly RawLogEvent[]): LogEventsClient {
  return {
    async filterLogEvents() {
      return { events };
    },
  };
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

describe("requests killed at their limit (specification §6, this node P2-N267)", () => {
  const ORIGINAL_LOG_GROUP = process.env.AWS_LAMBDA_LOG_GROUP_NAME;
  beforeEach(() => {
    process.env.AWS_LAMBDA_LOG_GROUP_NAME =
      "/aws/lambda/project-orchestrator-service";
  });
  afterEach(() => {
    if (ORIGINAL_LOG_GROUP === undefined) {
      delete process.env.AWS_LAMBDA_LOG_GROUP_NAME;
    } else {
      process.env.AWS_LAMBDA_LOG_GROUP_NAME = ORIGINAL_LOG_GROUP;
    }
  });

  it("says which of the three when the read cannot be made, and still renders — absent the permission", async () => {
    const err = new Error("denied");
    err.name = "AccessDeniedException";
    const { res, html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: {
          async filterLogEvents() {
            throw err;
          },
        },
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain("data-killed-requests-unreadable");
    expect(html).toContain("does not have permission");
  });

  it("says which of the three when the read is refused for another reason, and still renders", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: {
          async filterLogEvents() {
            throw new Error("ResourceNotFoundException");
          },
        },
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).toContain("data-killed-requests-unreadable");
    expect(html).toContain("the read was refused");
  });

  it("says the list is incomplete, and still renders, when there is no time left (node P2-N315)", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: {
          async filterLogEvents() {
            throw new Error("should never be called");
          },
        },
        getRemainingTimeMs: () => 0,
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).not.toContain("data-killed-requests-unreadable");
    expect(html).toContain("data-killed-requests-incomplete");
    expect(html).toContain(
      "the page had no time left to read any of the last 24 hours",
    );
  });

  it("shows an incomplete list, naming the part read, when the budget cuts the read short (node P2-N315, criterion 3)", async () => {
    const requestId = "3f4c4e4b-abcd-1234-efab-1234567890ab";
    const reportEvent: RawLogEvent = {
      timestamp: Date.parse("2026-10-30T11:55:00Z"),
      logStreamName: "stream-1",
      message:
        `REPORT RequestId: ${requestId}\tDuration: 1 ms\tBilled Duration: 1 ms\t` +
        `Memory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout`,
    };
    let callIndex = 0;
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: {
          async filterLogEvents() {
            callIndex += 1;
            if (callIndex === 1) return { events: [reportEvent] };
            const err = new Error("aborted");
            err.name = "AbortError";
            throw err;
          },
        },
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).not.toContain("data-killed-requests-unreadable");
    expect(html).toContain("data-killed-requests-incomplete");
    expect(html).toContain("the page ran out of its own time budget");
    expect(html).toContain("data-killed-requests");
    expect(html).toContain(`<code>${requestId}</code>`);
    expect(html).not.toContain("0 killed requests.");
  });

  it("shows an incomplete list, naming the cap, when a slice holds more than the events cap (node P2-N315, criterion 3)", async () => {
    const events: RawLogEvent[] = Array.from({ length: 201 }, (_, i) => ({
      timestamp: i,
      logStreamName: "stream-1",
      message:
        `REPORT RequestId: 00000000-0000-0000-0000-${String(i).padStart(12, "0")}\t` +
        `Duration: 1 ms\tBilled Duration: 1 ms\tMemory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout`,
    }));
    // The cap lands on the second slice, not the first, so the walk has
    // already covered one full slice when it stops: `searched.from`
    // differs from `searched.to`, and the note names the cap rather than
    // "no time left" (that wording is for when nothing was read at all).
    let callIndex = 0;
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: {
          async filterLogEvents() {
            callIndex += 1;
            return { events: callIndex === 1 ? [] : events };
          },
        },
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).not.toContain("data-killed-requests-unreadable");
    expect(html).toContain("data-killed-requests-incomplete");
    expect(html).toContain("the read reached its cap of 200 events");
    expect(html).not.toContain("0 killed requests.");
  });

  it("renders a killed request found only after its slice's own nextToken is followed — the defect itself (node P2-N315, criterion 2)", async () => {
    const requestId = "3f4c4e4b-abcd-1234-efab-1234567890ab";
    const reportEvent: RawLogEvent = {
      timestamp: Date.parse("2026-10-30T11:55:00Z"),
      logStreamName: "stream-1",
      message:
        `REPORT RequestId: ${requestId}\tDuration: 29003.37 ms\tBilled Duration: 29000 ms\t` +
        `Memory Size: 1024 MB\tMax Memory Used: 255 MB\tStatus: timeout`,
    };
    let firstPageAnswered = false;
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: {
          async filterLogEvents(args) {
            if (!firstPageAnswered && args.nextToken === undefined) {
              firstPageAnswered = true;
              return { events: [], nextToken: "page-2" };
            }
            if (args.nextToken === "page-2") {
              return { events: [reportEvent] };
            }
            return { events: [] };
          },
        },
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).not.toContain("data-killed-requests-unreadable");
    expect(html).not.toContain("data-killed-requests-incomplete");
    expect(html).toContain("data-killed-requests");
    expect(html).toContain(`<code>${requestId}</code>`);
  });

  it("lists a killed request naming its identifier, duration, memory used and log stream", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: fakeLogEventsClient([
          {
            timestamp: Date.parse("2026-10-30T11:55:00Z"),
            logStreamName: "2026/10/30/[$LATEST]abcdef0123456789",
            message:
              "REPORT RequestId: 3f4c4e4b-abcd-1234-efab-1234567890ab\tDuration: 29003.37 ms\tBilled Duration: 29000 ms\tMemory Size: 256 MB\tMax Memory Used: 255 MB\tStatus: timeout",
          },
        ]),
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).toContain("data-killed-requests");
    expect(html).toContain("<code>3f4c4e4b-abcd-1234-efab-1234567890ab</code>");
    expect(html).toContain("29003 ms");
    expect(html).toContain("255 MB used");
    expect(html).toContain("2026/10/30/[$LATEST]abcdef0123456789");
  });

  it("shows no killed requests, and no unreadable or incomplete note, when none are found", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState()), {
        killedRequestsClient: fakeLogEventsClient([]),
      }),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).toContain("0 killed requests.");
    expect(html).not.toContain("data-killed-requests-unreadable");
    expect(html).not.toContain("data-killed-requests-incomplete");
  });

  it("is refused when no client is configured — outside Lambda, the production default", async () => {
    const { html } = await get(
      appOver(repoWith(sampleState())),
      `/view/${OWNER}/${REPO}/errors`,
    );
    expect(html).toContain("data-killed-requests-unreadable");
    expect(html).toContain("the read was refused");
  });
});
