import { describe, expect, it, vi } from "vitest";

import {
  GithubAppRegisterFetcher,
  GithubFetchError,
} from "../src/planRegister/registerFetcher.js";

/**
 * `GithubAppRegisterFetcher` orchestration tests (chunk 1 child C,
 * node P2-N009) — the GitHub-side half of I5 ("no tool derives plan
 * state from anything but repository content fetched through the
 * GitHub App"). No real network access or credentials: `fetchImpl` and
 * the installation-token provider are both injected fakes, per this
 * node's charge ("make it testable without the credential").
 *
 * A content fetch (node P2-N289, criterion 4) always asks for the raw
 * media type and reads the answer's body as the file's own bytes
 * directly — `rawResponse` below, never `jsonResponse`'s base64
 * wrapper, which only the ref-resolution endpoints (`commits/{ref}`,
 * the default-branch read) still answer.
 */

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function rawResponse(text: string, ok = true, status = 200): Response {
  const byteLength = Buffer.byteLength(text, "utf-8");
  const map = new Map<string, string>([["content-length", String(byteLength)]]);
  return {
    ok,
    status,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
    text: async () => text,
  } as unknown as Response;
}

function errorResponse(status: number, text: string): Response {
  return {
    ok: false,
    status,
    json: async () => ({ message: text }),
    text: async () => text,
  } as unknown as Response;
}

function withEtag(body: unknown, etag: string): Response {
  const map = new Map<string, string>([["etag", etag]]);
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function notModified(): Response {
  return {
    ok: false,
    status: 304,
    headers: { get: () => null },
    text: async () => "",
  } as unknown as Response;
}

const FAKE_TOKEN = async () => "installation-token-abc";

describe("GithubAppRegisterFetcher", () => {
  it("resolves an explicit ref to a commit SHA and fetches content pinned to that SHA", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => jsonResponse({ sha: "deadbeef123" }))
      .mockImplementationOnce(async () => rawResponse("- P1-N001 [done] hi"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );

    const result = await fetcher.fetchPlanRegister("some-branch");

    expect(result).toEqual({
      content: "- P1-N001 [done] hi",
      ref: "some-branch",
      sha: "deadbeef123",
      fetchedAt: expect.any(String),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [commitsUrl] = fetchImpl.mock.calls[0]!;
    expect(String(commitsUrl)).toContain(
      "/repos/majodali/project-orchestrator/commits/some-branch",
    );
    const [contentsUrl, contentsInit] = fetchImpl.mock.calls[1]!;
    expect(String(contentsUrl)).toContain(
      "/repos/majodali/project-orchestrator/contents/docs/plan-register.md?ref=deadbeef123",
    );
    expect(
      (contentsInit as { headers: Record<string, string> }).headers.Accept,
    ).toBe("application/vnd.github.raw+json");
    expect(
      (contentsInit as { headers: Record<string, string> }).headers[
        "Accept-Encoding"
      ],
    ).toBe("identity");
  });

  it("resolves the default branch first when no ref is given", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        jsonResponse({ default_branch: "main" }),
      )
      .mockImplementationOnce(async () => jsonResponse({ sha: "cafef00d" }))
      .mockImplementationOnce(async () => rawResponse("- P1-N001 [done] hi"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );

    const result = await fetcher.fetchPlanRegister();

    expect(result.ref).toBe("main");
    expect(result.sha).toBe("cafef00d");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      "https://api.github.com/repos/majodali/project-orchestrator",
    );
  });

  it("sends the installation token as a Bearer header on every call", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => jsonResponse({ sha: "abc" }))
      .mockImplementationOnce(async () => rawResponse("x"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    await fetcher.fetchPlanRegister("main");

    for (const call of fetchImpl.mock.calls) {
      const init = call[1] as { headers: Record<string, string> };
      expect(init.headers.Authorization).toBe("Bearer installation-token-abc");
    }
  });

  it("throws GithubFetchError, naming status and body, when ref resolution fails", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => errorResponse(404, "Not Found"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );

    await expect(
      fetcher.fetchPlanRegister("no-such-ref"),
    ).rejects.toMatchObject({
      name: "GithubFetchError",
      status: 404,
    });
  });

  it("throws GithubFetchError when content fetch fails", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => jsonResponse({ sha: "abc" }))
      .mockImplementationOnce(async () => errorResponse(404, "no such file"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );

    await expect(fetcher.fetchPlanRegister("main")).rejects.toBeInstanceOf(
      GithubFetchError,
    );
  });
});

/**
 * The two cuts node P2-N179 made to this fetcher's call count: a
 * second read of the same ref resolution reuses an ETag, which GitHub
 * does not count against the installation's limit when the answer is
 * unchanged (criterion 2); and a second read of the same file at the
 * same commit SHA costs no GitHub call at all, since content pinned to
 * a SHA never changes. Node P2-N289 adds a third: `resolveRef` also
 * carries the resolved commit's own tree SHA, read from this same
 * answer (criterion 5).
 */
describe("GithubAppRegisterFetcher's conditional-GET and content caching", () => {
  it("sends no If-None-Match on the first read of a ref, and caches its ETag", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        withEtag(
          { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } },
          '"etag-1"',
        ),
      );

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    const resolved = await fetcher.resolveRef("main");
    expect(resolved.sha).toBe("a".repeat(40));
    expect(resolved.treeSha).toBe("b".repeat(40));
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(
      (init as { headers: Record<string, string> }).headers["If-None-Match"],
    ).toBeUndefined();
  });

  it("sends the cached ETag on a second resolution and reuses a 304's cached body", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        withEtag(
          { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } },
          '"etag-1"',
        ),
      )
      .mockImplementationOnce(async () => notModified());

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    expect((await fetcher.resolveRef("main")).sha).toBe("a".repeat(40));
    const second = await fetcher.resolveRef("main");
    expect(second.sha).toBe("a".repeat(40));
    expect(second.treeSha).toBe("b".repeat(40));

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchImpl.mock.calls[1]!;
    expect(
      (secondInit as { headers: Record<string, string> }).headers[
        "If-None-Match"
      ],
    ).toBe('"etag-1"');
  });

  it("re-resolves to a new SHA when the ref really moved, 304 or not", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        withEtag(
          { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } },
          '"etag-1"',
        ),
      )
      .mockImplementationOnce(async () =>
        withEtag(
          { sha: "d".repeat(40), commit: { tree: { sha: "e".repeat(40) } } },
          '"etag-2"',
        ),
      );

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    expect((await fetcher.resolveRef("main")).sha).toBe("a".repeat(40));
    expect((await fetcher.resolveRef("main")).sha).toBe("d".repeat(40));
  });

  it("reads a file's content at one SHA once, never again at that same SHA", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => rawResponse("- P1-N001 [done] hi"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    const sha = "a".repeat(40);
    const first = await fetcher.readFileAtSha(sha, "orchestration/state.json");
    const second = await fetcher.readFileAtSha(sha, "orchestration/state.json");

    expect(first).toBe("- P1-N001 [done] hi");
    expect(second).toBe("- P1-N001 [done] hi");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("still reads a different file, or the same file at a different SHA", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => rawResponse("one"))
      .mockImplementationOnce(async () => rawResponse("two"))
      .mockImplementationOnce(async () => rawResponse("three"));

    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    const shaA = "a".repeat(40);
    const shaB = "b".repeat(40);
    expect(await fetcher.readFileAtSha(shaA, "x.md")).toBe("one");
    expect(await fetcher.readFileAtSha(shaA, "y.md")).toBe("two");
    expect(await fetcher.readFileAtSha(shaB, "x.md")).toBe("three");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("primes the cache for a SHA this reader never fetched, so a later read of it costs no call (criterion 7)", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const fetcher = new GithubAppRegisterFetcher(
      "majodali",
      "project-orchestrator",
      FAKE_TOKEN,
      fetchImpl,
    );
    const sha = "c".repeat(40);
    fetcher.primeContentAtSha(sha, "orchestration/state.json", "{}\n");

    await expect(
      fetcher.readFileAtSha(sha, "orchestration/state.json"),
    ).resolves.toBe("{}\n");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
