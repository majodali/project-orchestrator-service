import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  CONTENTS_BASE64_LIMIT_BYTES,
  CONTENTS_ENDPOINT_LIMIT_BYTES,
  FileTooLargeError,
  GithubAppRegisterFetcher,
} from "../src/planRegister/registerFetcher.js";
import {
  NOW,
  OWNER,
  REPO,
  SHA_A,
  attributeText,
  expectViewHeaders,
  textOf,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * Large files (node P2-N021, task E2; criterion V5 of the
 * specification of P2-N003, child 1). GitHub's contents endpoint
 * returns the raw media type's answer in one call for a file of any
 * size up to 100 MB; above that it is not supported
 * (https://docs.github.com/en/rest/repos/contents, "Get repository
 * content", read 2026-10-30). Before node P2-N289, the fetcher learned
 * a file was this large only after a first, default-media-type call
 * came back empty (`encoding: "none"`), so it always asked for the raw
 * media type second. P2-N289 (criterion 4) asks for the raw media type
 * from the start instead, in the one call every size now takes. A fake
 * GitHub serves that behaviour here: the file is read in full, or the
 * page refuses it naming the file and its size, from `Content-Length`.
 * It is never read as empty.
 */

/** A state file above the base64 limit: one task whose notes carry the
 * padding, and a last task T500 the page must show. */
function largeState(): string {
  const node = {
    id: "P1-N001",
    title: "The root of the plan",
    outcome: "It exists.",
    stage: "done",
    parent: null,
    after: [],
    hold: null,
    docs: { plan: null, spec: null },
    done: "2026-10-30",
    note: null,
  };
  const task = (id: string, notes: string | null, summary: string | null) => ({
    id,
    node: "P1-N001",
    step: "execute",
    status: "closed",
    role: null,
    model: null,
    tokens: { in: null, out: null },
    opened: null,
    closed: "2026-10-30T01:00:00Z",
    ref: null,
    pr: null,
    summary,
    notes,
  });
  const tasks: unknown[] = [];
  let size = 0;
  let n = 1;
  while (size <= CONTENTS_BASE64_LIMIT_BYTES + 4096) {
    const t = task(`T${String(n).padStart(3, "0")}`, "x".repeat(900), null);
    tasks.push(t);
    size += JSON.stringify(t).length + 8;
    n += 1;
  }
  tasks.push(task("T999", null, "the last task of a large state file ✓"));
  return (
    JSON.stringify(
      {
        schema: 0,
        project: `${OWNER}/${REPO}`,
        nodes: [node],
        tasks,
        decisions: [],
      },
      null,
      2,
    ) + "\n"
  );
}

interface FakeGithubOptions {
  /** The `Content-Length` the raw answer reports, if not the file's
   * own byte length. */
  reportedSize?: number;
  /** Bytes the raw answer drops from the end, while still reporting
   * the file's own full size in `Content-Length` — a short read. */
  truncateRawBy?: number;
}

function fakeGithub(
  files: Map<string, string>,
  options: FakeGithubOptions = {},
) {
  const contentsRequests: Array<{ path: string; accept: string }> = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === `/repos/${OWNER}/${REPO}`) {
      return Response.json({ default_branch: "main" });
    }
    if (url.pathname.startsWith(`/repos/${OWNER}/${REPO}/commits/`)) {
      return Response.json({ sha: SHA_A });
    }
    const prefix = `/repos/${OWNER}/${REPO}/contents/`;
    if (url.pathname.startsWith(prefix)) {
      const path = url.pathname.slice(prefix.length);
      const headers = new Headers(init?.headers);
      const accept = headers.get("Accept") ?? "";
      contentsRequests.push({ path, accept });
      expect(accept).toBe("application/vnd.github.raw+json");
      expect(url.searchParams.get("ref")).toBe(SHA_A);
      const text = files.get(path);
      if (text === undefined) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      const bytes = Buffer.from(text, "utf-8");
      const reportedSize = options.reportedSize ?? bytes.length;
      return new Response(
        bytes.subarray(0, bytes.length - (options.truncateRawBy ?? 0)),
        { headers: { "content-length": String(reportedSize) } },
      );
    }
    return new Response("unexpected", { status: 500 });
  });
  const reader = new GithubAppRegisterFetcher(
    OWNER,
    REPO,
    async () => "fake-installation-token",
    fetchImpl,
  );
  return { reader, contentsRequests };
}

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  viewEnv();
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

async function taskPage(reader: GithubAppRegisterFetcher) {
  const app = createApp({ view: { reader, now: () => NOW } });
  const res = await app.request(`/view/${OWNER}/${REPO}/task/T999`, {
    headers: { Cookie: validCookie() },
  });
  expectViewHeaders(res);
  return { res, html: await res.text() };
}

describe("V5 — a file above the contents endpoint's base64 limit", () => {
  it("is read in full with one raw-media-type call, at the same SHA, and the page shows its last line", async () => {
    const state = largeState();
    expect(Buffer.byteLength(state)).toBeGreaterThan(
      CONTENTS_BASE64_LIMIT_BYTES,
    );
    const { reader, contentsRequests } = fakeGithub(
      new Map([["orchestration/state.json", state]]),
    );
    const { res, html } = await taskPage(reader);
    expect(res.status).toBe(200);
    expect(textOf(html)).toContain("the last task of a large state file ✓");
    // One call per file (node P2-N289, criterion 4), not two: no
    // default-media-type attempt before the raw one.
    expect(contentsRequests).toEqual([
      {
        path: "orchestration/state.json",
        accept: "application/vnd.github.raw+json",
      },
      {
        path: "orchestration/orchestrator.json",
        accept: "application/vnd.github.raw+json",
      },
    ]);
    // The reader returns every byte.
    await expect(
      reader.readFileAtSha(SHA_A, "orchestration/state.json"),
    ).resolves.toBe(state);
  });

  it("is refused, naming the file and its size, when the raw read comes back short", async () => {
    const state = largeState();
    const size = Buffer.byteLength(state);
    const { reader } = fakeGithub(
      new Map([["orchestration/state.json", state]]),
      { truncateRawBy: 10 },
    );
    const { res, html } = await taskPage(reader);
    expect(res.status).toBe(502);
    expect(attributeText(html, "data-failing-file")).toBe(
      "orchestration/state.json",
    );
    expect(attributeText(html, "data-file-size")).toBe(String(size));
    expect(textOf(html)).toContain(
      `The file orchestration/state.json is ${size} bytes at ${SHA_A}, and this page refuses it`,
    );
    expect(textOf(html)).not.toContain("the last task of a large state file");
    expect(html).not.toContain("data-field");
  });

  it("is refused, naming the file and its size, above the endpoint's 100 MB limit, before its body is read", async () => {
    const reportedSize = CONTENTS_ENDPOINT_LIMIT_BYTES + 1;
    const { reader, contentsRequests } = fakeGithub(
      new Map([["orchestration/state.json", largeState()]]),
      { reportedSize },
    );
    const { res, html } = await taskPage(reader);
    expect(res.status).toBe(502);
    expect(attributeText(html, "data-failing-file")).toBe(
      "orchestration/state.json",
    );
    expect(attributeText(html, "data-file-size")).toBe(String(reportedSize));
    // The one call the single-call design must make to learn the size
    // at all (node P2-N289, criterion 4) — refused from its
    // `Content-Length` header, before `res.text()` ever reads the
    // body (`largeState()`'s own few megabytes, never the reported
    // size): still cheaper than today's old two-call path, which paid
    // for a whole extra round trip to learn the same thing.
    expect(contentsRequests).toEqual([
      {
        path: "orchestration/state.json",
        accept: "application/vnd.github.raw+json",
      },
    ]);
    await expect(
      reader.readFileAtSha(SHA_A, "orchestration/state.json"),
    ).rejects.toBeInstanceOf(FileTooLargeError);
  });
});
