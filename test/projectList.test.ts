import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PROJECT_LIST_TTL_MS,
  PROJECTS_PATH,
  parseProjectsFile,
  readProjectsFileText,
  resetProjectListCacheForTests,
  resolveProjectList,
} from "../src/projectList.js";
import type {
  ProjectListResolution,
  ResolvedProjectList,
} from "../src/projectList.js";
import {
  GithubAppRegisterFetcher,
  GithubFetchError,
} from "../src/planRegister/registerFetcher.js";
import {
  GithubRateLimitTracker,
  wrapFetchWithRateLimit,
} from "../src/planRegister/githubRateLimit.js";
import {
  getRequestScope,
  runWithRequestScope,
} from "../src/model/requestScope.js";
import { FakeRepository, OWNER, REPO } from "./support/view.js";

/**
 * The deployment's served project list, when it is backed by a
 * checked file (node P6-N087): `orchestration/projects.json` in the
 * anchor repository, read through the same `CommitReader` the
 * settings file uses, with `MCP_PROJECTS`/`MCP_PROJECT` standing in
 * for it whenever the file is absent or unreadable for any other
 * reason. Every scenario here is exercised with an injected reader,
 * clock and memo: no test reaches git, and no test shares another's
 * memo (criterion 1).
 */

const ANCHOR_ENV = { MCP_PROJECT: `${OWNER}/${REPO}` };
const SHA = "a".repeat(40);

function freshRepo(): FakeRepository {
  const repo = new FakeRepository(OWNER, REPO);
  repo.heads.set("main", SHA);
  return repo;
}

function okResult(
  result: ProjectListResolution,
): asserts result is { ok: true; list: ResolvedProjectList } {
  expect(result.ok).toBe(true);
}

beforeEach(() => resetProjectListCacheForTests());

describe("readProjectsFileText", () => {
  it("answers the file's text at the given commit", async () => {
    const repo = freshRepo();
    repo.setFile(SHA, PROJECTS_PATH, '{"projects":["a/b"]}');
    expect(await readProjectsFileText(repo, SHA)).toBe('{"projects":["a/b"]}');
  });

  it("answers null on a 404, never throwing past it", async () => {
    const repo = freshRepo();
    expect(await readProjectsFileText(repo, SHA)).toBeNull();
  });

  it("rethrows any other failure", async () => {
    const repo = freshRepo();
    repo.failRead = { path: PROJECTS_PATH, status: 502 };
    await expect(readProjectsFileText(repo, SHA)).rejects.toThrow(
      GithubFetchError,
    );
  });
});

describe("parseProjectsFile (criterion 4)", () => {
  const where = `${PROJECTS_PATH} in ${OWNER}/${REPO} at ${SHA}`;

  it("parses a valid file", () => {
    const result = parseProjectsFile('{"projects":["a/b","c/d"]}', where);
    expect(result).toEqual({
      ok: true,
      projects: [
        { owner: "a", repo: "b" },
        { owner: "c", repo: "d" },
      ],
    });
  });

  it("ignores a key the schema does not name", () => {
    const result = parseProjectsFile(
      '{"projects":["a/b"],"note":"owner-only"}',
      where,
    );
    expect(result.ok).toBe(true);
  });

  it("trims whitespace around an item", () => {
    const result = parseProjectsFile('{"projects":[" a/b "]}', where);
    expect(result).toEqual({ ok: true, projects: [{ owner: "a", repo: "b" }] });
  });

  for (const [label, text] of [
    ["not valid JSON", "{not json"],
    ["not an object", "[]"],
    ["no projects key", "{}"],
    ["projects not an array", '{"projects":"a/b"}'],
    ["an empty array", '{"projects":[]}'],
    ["an item that is not a string", '{"projects":[1]}'],
    ["an item that is not owner/repo", '{"projects":["not-a-slash-shape"]}'],
    ["a duplicate", '{"projects":["a/b","a/b"]}'],
  ] as const) {
    it(`refuses ${label}, naming the file, the commit and what was required`, () => {
      const result = parseProjectsFile(text, where);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.missing).toHaveLength(1);
      expect(result.missing[0]).toContain(where);
    });
  }

  it("refuses more than 50 projects", () => {
    const many = Array.from({ length: 51 }, (_, i) => `owner/repo${i}`);
    const result = parseProjectsFile(JSON.stringify({ projects: many }), where);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing[0]).toContain("51");
  });

  it("names the offending item in a malformed-item refusal", () => {
    const result = parseProjectsFile('{"projects":["a/b","nope"]}', where);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing[0]).toContain("nope");
  });

  it("names the duplicate in a duplicate refusal", () => {
    const result = parseProjectsFile('{"projects":["a/b","a/b"]}', where);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing[0]).toContain("duplicate a/b");
  });
});

describe("resolveProjectList — the anchor (criterion 2)", () => {
  it("is the first item of MCP_PROJECTS", async () => {
    const repo = freshRepo();
    const result = await resolveProjectList({
      env: { MCP_PROJECTS: `${OWNER}/${REPO},someone/else` },
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.anchor).toEqual({ owner: OWNER, repo: REPO });
  });

  it("is named by MCP_PROJECT alone, the spelling of a list of one", async () => {
    const repo = freshRepo();
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.anchor).toEqual({ owner: OWNER, repo: REPO });
  });

  it("refuses with no fallback when the environment names no anchor at all", async () => {
    const result = await resolveProjectList({
      env: {},
      readerFor: () => freshRepo(),
      cache: new Map(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing.join(" ")).toContain("MCP_PROJECTS");
  });
});

describe("resolveProjectList — precedence (criteria 3, 5, 6, 8)", () => {
  it("stands on the environment list, unchanged down to source/sha/fallback, when the file is absent (criterion 3)", async () => {
    const repo = freshRepo();
    const result = await resolveProjectList({
      env: { MCP_PROJECTS: `${OWNER}/${REPO},someone/else` },
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.source).toBe("environment");
    expect(result.list.sha).toBeNull();
    expect(result.list.fallback).toBeNull();
    expect(result.list.projects).toEqual([
      { owner: OWNER, repo: REPO },
      { owner: "someone", repo: "else" },
    ]);
  });

  it("wins when it exists and parses, naming the commit read", async () => {
    const repo = freshRepo();
    repo.setFile(SHA, PROJECTS_PATH, '{"projects":["other/one"]}');
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.source).toBe("file");
    expect(result.list.sha).toBe(SHA);
    expect(result.list.fallback).toBeNull();
  });

  it("always includes the anchor, prepended when the file does not list it (criterion 6)", async () => {
    const repo = freshRepo();
    repo.setFile(SHA, PROJECTS_PATH, '{"projects":["other/one"]}');
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.projects).toEqual([
      { owner: OWNER, repo: REPO },
      { owner: "other", repo: "one" },
    ]);
  });

  it("leaves the anchor in place when the file does list it", async () => {
    const repo = freshRepo();
    repo.setFile(
      SHA,
      PROJECTS_PATH,
      `{"projects":["other/one","${OWNER}/${REPO}"]}`,
    );
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.projects).toEqual([
      { owner: "other", repo: "one" },
      { owner: OWNER, repo: REPO },
    ]);
  });

  it("refuses outright on a malformed file, with no fallback (criterion 4)", async () => {
    const repo = freshRepo();
    repo.setFile(SHA, PROJECTS_PATH, '{"projects":[]}');
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing[0]).toContain(PROJECTS_PATH);
      expect(result.missing[0]).toContain(SHA);
    }
  });

  it("falls back to the environment list, naming why, on any other failure (criterion 5)", async () => {
    const repo = freshRepo();
    repo.failRead = { path: PROJECTS_PATH, status: 502 };
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.source).toBe("environment");
    expect(result.list.sha).toBeNull();
    expect(result.list.fallback).toContain("502");
  });

  it("falls back to the environment list when resolving the ref itself fails", async () => {
    const repo = freshRepo();
    repo.heads.delete("main");
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.source).toBe("environment");
    expect(result.list.fallback).not.toBeNull();
  });

  it("falls back to the environment list when the reader itself cannot be built", async () => {
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => {
        throw new Error("GitHub App is not configured");
      },
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.source).toBe("environment");
    expect(result.list.fallback).toContain("GitHub App is not configured");
  });

  it("never names a token or a URL in the fallback", async () => {
    const repo = freshRepo();
    repo.failRead = { path: PROJECTS_PATH, status: 502 };
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.fallback).not.toContain("http");
    expect(result.list.fallback).not.toContain("Bearer");
  });

  it("the preview's own anchor, with no such file, leaves the environment list standing (criterion 8)", async () => {
    // The preview's fixture project carries no orchestration/projects.json
    // at all: the same 404 path criterion 3 already covers, exercised
    // again here under the preview's own name for the record.
    const repo = freshRepo();
    const result = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repo,
      cache: new Map(),
    });
    okResult(result);
    expect(result.list.source).toBe("environment");
  });
});

describe("resolveProjectList — the memo (criterion 7)", () => {
  it("resolves once and reuses the answer within the TTL", async () => {
    const repo = freshRepo();
    let resolveRefCalls = 0;
    const counting = Object.create(repo) as FakeRepository;
    counting.resolveRef = (ref?: string) => {
      resolveRefCalls += 1;
      return repo.resolveRef(ref);
    };
    let now = new Date("2026-01-01T00:00:00Z");
    const cache = new Map();
    const opts = {
      env: ANCHOR_ENV,
      readerFor: () => counting,
      cache,
      now: () => now,
    };
    await resolveProjectList(opts);
    await resolveProjectList(opts);
    expect(resolveRefCalls).toBe(1);

    now = new Date(now.getTime() + PROJECT_LIST_TTL_MS + 1);
    await resolveProjectList(opts);
    expect(resolveRefCalls).toBe(2);
  });

  it("awaits the same in-flight resolve rather than starting a second one", async () => {
    const repo = freshRepo();
    let resolveRefCalls = 0;
    const slow = Object.create(repo) as FakeRepository;
    slow.resolveRef = async (ref?: string) => {
      resolveRefCalls += 1;
      await new Promise((r) => setTimeout(r, 5));
      return repo.resolveRef(ref);
    };
    const cache = new Map();
    const opts = { env: ANCHOR_ENV, readerFor: () => slow, cache };
    const [a, b] = await Promise.all([
      resolveProjectList(opts),
      resolveProjectList(opts),
    ]);
    expect(resolveRefCalls).toBe(1);
    expect(a).toEqual(b);
  });

  it("memoises a malformed-file refusal and a fallback as well as a success", async () => {
    const repo = freshRepo();
    repo.failRead = { path: PROJECTS_PATH, status: 502 };
    let calls = 0;
    const counting = Object.create(repo) as FakeRepository;
    counting.resolveRef = (ref?: string) => {
      calls += 1;
      return repo.resolveRef(ref);
    };
    const cache = new Map();
    const opts = { env: ANCHOR_ENV, readerFor: () => counting, cache };
    await resolveProjectList(opts);
    await resolveProjectList(opts);
    expect(calls).toBe(1);
  });

  it("gives a fresh cache to each caller that supplies its own, so no test shares another's memo", async () => {
    const repoA = freshRepo();
    repoA.setFile(SHA, PROJECTS_PATH, '{"projects":["only/a"]}');
    const resultA = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repoA,
      cache: new Map(),
    });

    const repoB = freshRepo();
    repoB.setFile(SHA, PROJECTS_PATH, '{"projects":["only/b"]}');
    const resultB = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repoB,
      cache: new Map(),
    });

    okResult(resultA);
    okResult(resultB);
    expect(resultA.list.projects).not.toEqual(resultB.list.projects);
  });

  it("resetProjectListCacheForTests clears the default, shared memo", async () => {
    const repoA = freshRepo();
    repoA.setFile(SHA, PROJECTS_PATH, '{"projects":["only/a"]}');
    const resultA = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repoA,
    });
    okResult(resultA);
    expect(resultA.list.projects).toEqual([
      { owner: OWNER, repo: REPO },
      { owner: "only", repo: "a" },
    ]);

    resetProjectListCacheForTests();

    const repoB = freshRepo();
    repoB.setFile(SHA, PROJECTS_PATH, '{"projects":["only/b"]}');
    const resultB = await resolveProjectList({
      env: ANCHOR_ENV,
      readerFor: () => repoB,
    });
    okResult(resultB);
    expect(resultB.list.projects).toEqual([
      { owner: OWNER, repo: REPO },
      { owner: "only", repo: "b" },
    ]);
  });
});

describe("resolveProjectList — GitHub call counters (criterion 7)", () => {
  /** A minimal GitHub fetch stub for `GithubAppRegisterFetcher` itself
   * (not `FakeRepository`, which never calls through
   * `instrumentedFetch` at all): answers only the three calls
   * `resolveRef` and `readFileAtSha` make, so every call this test
   * sees is counted by the same `recordGithubCall` production goes
   * through (`src/planRegister/githubRateLimit.ts`). */
  function fakeGithubFetch(
    owner: string,
    repo: string,
    sha: string,
    fileText: string,
  ): typeof fetch {
    const base = `https://api.github.com/repos/${owner}/${repo}`;
    return (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === base) {
        return new Response(JSON.stringify({ default_branch: "main" }), {
          status: 200,
        });
      }
      if (url === `${base}/commits/main`) {
        return new Response(
          JSON.stringify({ sha, commit: { tree: { sha: `tree${sha}` } } }),
          { status: 200 },
        );
      }
      if (url === `${base}/contents/${PROJECTS_PATH}?ref=${sha}`) {
        return new Response(fileText, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
  }

  it("measures the ref resolution and the file read, warm and cold (RU-019)", async () => {
    const owner = "majodali";
    const repo = "project-orchestrator";
    const sha = "f".repeat(40);
    const tracker = new GithubRateLimitTracker();
    const instrumented = wrapFetchWithRateLimit(
      fakeGithubFetch(owner, repo, sha, '{"projects":["other/one"]}'),
      tracker,
    );
    const fetcher = new GithubAppRegisterFetcher(
      owner,
      repo,
      async () => "fake-token",
      instrumented,
    );
    const cache = new Map();
    const opts = {
      env: { MCP_PROJECT: `${owner}/${repo}` },
      readerFor: () => fetcher,
      cache,
    };

    await runWithRequestScope(
      { requestId: null, project: null, place: null },
      async () => {
        const cold = await resolveProjectList(opts);
        expect(cold.ok).toBe(true);
        const coldCounts = getRequestScope().githubCalls!;
        // Default branch + commits/{ref}: both "ref" (criterion 1's
        // own family boundary); the file's own content: "otherRead".
        expect(coldCounts.ref).toBe(2);
        expect(coldCounts.otherRead).toBe(1);

        const warm = await resolveProjectList(opts);
        expect(warm.ok).toBe(true);
        const warmCounts = getRequestScope().githubCalls!;
        // Served from the memo: the warm call adds neither (RU-019:
        // the number is recorded whichever way it falls — here, zero).
        expect(warmCounts.ref).toBe(2);
        expect(warmCounts.otherRead).toBe(1);
      },
    );
  });
});

describe("resolveProjectList — the project-list log line (specification §8)", () => {
  function loggedLines(fn: () => Promise<void>): Promise<unknown[]> {
    const logged: unknown[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });
    return fn()
      .then(() => logged)
      .finally(() => spy.mockRestore());
  }

  it("emits one project-list line naming the anchor, source and ms on a memo miss when the file is absent", async () => {
    const repo = freshRepo();
    const lines = await loggedLines(async () => {
      await resolveProjectList({
        env: ANCHOR_ENV,
        readerFor: () => repo,
        cache: new Map(),
        now: () => new Date("2026-12-29T00:00:00Z"),
      });
    });
    const line = lines.find(
      (l): l is Record<string, unknown> =>
        typeof l === "object" &&
        l !== null &&
        (l as { event?: unknown }).event === "project-list",
    );
    expect(line).toMatchObject({
      event: "project-list",
      anchor: `${OWNER}/${REPO}`,
      source: "environment",
      sha: null,
      fallback: null,
    });
    expect(typeof (line as { ms: unknown }).ms).toBe("number");
  });

  it("names the commit read when the file wins", async () => {
    const repo = freshRepo();
    repo.setFile(SHA, PROJECTS_PATH, '{"projects":["other/one"]}');
    const lines = await loggedLines(async () => {
      await resolveProjectList({
        env: ANCHOR_ENV,
        readerFor: () => repo,
        cache: new Map(),
      });
    });
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "project-list",
        source: "file",
        sha: SHA,
        fallback: null,
      }),
    );
  });

  it("names the fallback reason when any other read failure falls back to the environment list", async () => {
    const repo = freshRepo();
    repo.failRead = { path: PROJECTS_PATH, status: 502 };
    const lines = await loggedLines(async () => {
      await resolveProjectList({
        env: ANCHOR_ENV,
        readerFor: () => repo,
        cache: new Map(),
      });
    });
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "project-list",
        source: "environment",
        sha: null,
        fallback: expect.stringContaining("502"),
      }),
    );
  });

  it("carries the request scope's own requestId, project and place, as every other line does", async () => {
    const repo = freshRepo();
    const lines = await loggedLines(() =>
      runWithRequestScope(
        {
          requestId: "req-9",
          project: "owner/repo",
          place: "/mcp/:owner/:repo",
        },
        async () => {
          await resolveProjectList({
            env: ANCHOR_ENV,
            readerFor: () => repo,
            cache: new Map(),
          });
        },
      ),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "project-list",
        requestId: "req-9",
        project: "owner/repo",
        place: "/mcp/:owner/:repo",
      }),
    );
  });

  it("emits nothing on a warm, memoised call — at most one line a minute per instance", async () => {
    const repo = freshRepo();
    const cache = new Map();
    const opts = { env: ANCHOR_ENV, readerFor: () => repo, cache };
    await resolveProjectList(opts);
    const lines = await loggedLines(async () => {
      await resolveProjectList(opts);
    });
    expect(
      lines.filter((l) => (l as { event?: unknown }).event === "project-list"),
    ).toHaveLength(0);
  });
});
