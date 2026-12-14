import { describe, expect, it, vi } from "vitest";

import {
  classifyGithubCall,
  GithubRateLimitExceededError,
  GithubRateLimitTracker,
  wrapFetchWithRateLimit,
} from "../src/planRegister/githubRateLimit.js";
import {
  getRequestScope,
  runWithRequestScope,
} from "../src/model/requestScope.js";

/**
 * The rate-limit tracker and the fetch it wraps (node P2-N179): read
 * every GitHub answer's `x-ratelimit-*` headers, and, once GitHub
 * itself answers the primary limit exceeded, refuse every later call
 * with no network attempt until the reset time (criteria 3 and 4).
 */

function headersResponse(
  init: { ok: boolean; status: number },
  headers: Record<string, string>,
): Response {
  const map = new Map(Object.entries(headers));
  return {
    ok: init.ok,
    status: init.status,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
    text: async () => "",
  } as unknown as Response;
}

const RESET_SECONDS = 1_800_000_000;
const RESET_AT = new Date(RESET_SECONDS * 1000);

describe("GithubRateLimitTracker", () => {
  it("has no reading before any call answers with the headers", () => {
    const tracker = new GithubRateLimitTracker();
    expect(tracker.lastSeen()).toBeNull();
    expect(tracker.remainingShare()).toBeNull();
    expect(tracker.isLow(0.5)).toBe(false);
  });

  it("records a reading from an ordinary answer's headers", () => {
    const tracker = new GithubRateLimitTracker();
    tracker.record(
      headersResponse(
        { ok: true, status: 200 },
        {
          "x-ratelimit-remaining": "4000",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    expect(tracker.lastSeen()).toMatchObject({
      remaining: 4000,
      limit: 5000,
      resetAt: RESET_AT,
    });
    expect(tracker.remainingShare()).toBe(0.8);
    expect(tracker.isLow(0.1)).toBe(false);
  });

  it("is low once the remaining share falls under the given share", () => {
    const tracker = new GithubRateLimitTracker();
    tracker.record(
      headersResponse(
        { ok: true, status: 200 },
        {
          "x-ratelimit-remaining": "400",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    expect(tracker.isLow(0.1)).toBe(true);
    expect(tracker.isLow(0.05)).toBe(false);
  });

  it("ignores a response with no headers at all (a test's bare mock)", () => {
    const tracker = new GithubRateLimitTracker();
    expect(() =>
      tracker.record({ ok: true, status: 200 } as unknown as Response),
    ).not.toThrow();
    expect(tracker.lastSeen()).toBeNull();
  });

  it("refuses every call once a prior answer exceeded the limit, until the reset", () => {
    const tracker = new GithubRateLimitTracker();
    tracker.record(
      headersResponse(
        { ok: false, status: 403 },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    expect(() =>
      tracker.refuseIfExhausted(new Date((RESET_SECONDS - 1) * 1000)),
    ).toThrow(GithubRateLimitExceededError);
    try {
      tracker.refuseIfExhausted(new Date((RESET_SECONDS - 1) * 1000));
    } catch (err) {
      expect(err).toBeInstanceOf(GithubRateLimitExceededError);
      expect((err as GithubRateLimitExceededError).resetAt).toEqual(RESET_AT);
      expect((err as GithubRateLimitExceededError).message).toContain(
        RESET_AT.toISOString(),
      );
    }
  });

  it("stops refusing once the reset time has passed", () => {
    const tracker = new GithubRateLimitTracker();
    tracker.record(
      headersResponse(
        { ok: false, status: 403 },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    expect(() =>
      tracker.refuseIfExhausted(new Date((RESET_SECONDS + 1) * 1000)),
    ).not.toThrow();
  });
});

describe("wrapFetchWithRateLimit", () => {
  it("passes an ordinary call through and records its headers", async () => {
    const tracker = new GithubRateLimitTracker();
    const inner = vi.fn<typeof fetch>().mockResolvedValue(
      headersResponse(
        { ok: true, status: 200 },
        {
          "x-ratelimit-remaining": "999",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    const wrapped = wrapFetchWithRateLimit(inner, tracker);
    const res = await wrapped("https://api.github.com/repos/a/b");
    expect(res.ok).toBe(true);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(tracker.lastSeen()?.remaining).toBe(999);
  });

  it("turns GitHub's own 403/remaining-0 answer into GithubRateLimitExceededError", async () => {
    const tracker = new GithubRateLimitTracker();
    const inner = vi.fn<typeof fetch>().mockResolvedValue(
      headersResponse(
        { ok: false, status: 403 },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    const wrapped = wrapFetchWithRateLimit(inner, tracker);
    await expect(
      wrapped("https://api.github.com/repos/a/b"),
    ).rejects.toBeInstanceOf(GithubRateLimitExceededError);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("never retries into GitHub before the reset time once exceeded", async () => {
    const tracker = new GithubRateLimitTracker();
    const inner = vi.fn<typeof fetch>().mockResolvedValue(
      headersResponse(
        { ok: false, status: 403 },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS),
        },
      ),
    );
    let now = new Date((RESET_SECONDS - 10) * 1000);
    const wrapped = wrapFetchWithRateLimit(inner, tracker, () => now);

    await expect(
      wrapped("https://api.github.com/repos/a/b"),
    ).rejects.toBeInstanceOf(GithubRateLimitExceededError);
    expect(inner).toHaveBeenCalledTimes(1);

    // A second call, still before the reset: refused with no network
    // attempt at all (criterion 4 — never retried before that time).
    now = new Date((RESET_SECONDS - 1) * 1000);
    await expect(
      wrapped("https://api.github.com/repos/a/b"),
    ).rejects.toBeInstanceOf(GithubRateLimitExceededError);
    expect(inner).toHaveBeenCalledTimes(1);

    // Past the reset: calls through again.
    now = new Date((RESET_SECONDS + 1) * 1000);
    inner.mockResolvedValue(
      headersResponse(
        { ok: true, status: 200 },
        {
          "x-ratelimit-remaining": "4999",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-reset": String(RESET_SECONDS + 3600),
        },
      ),
    );
    const res = await wrapped("https://api.github.com/repos/a/b");
    expect(res.ok).toBe(true);
    expect(inner).toHaveBeenCalledTimes(2);
  });
});

/**
 * The per-request call counter (node P2-N289, criterion 1): every
 * `wrapFetchWithRateLimit` call is sorted into a family and counted on
 * the ambient request scope, a 304 counted apart since GitHub does not
 * bill it, and a call made outside any `runWithRequestScope` counts
 * against nothing and throws nothing.
 */
describe("wrapFetchWithRateLimit's call counter", () => {
  it("classifies a state read, a journal read, a tree, a commit, a ref update and a pull request", () => {
    expect(classifyGithubCall("https://api.github.com/repos/a/b", "GET")).toBe(
      "ref",
    );
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/commits/main",
        "GET",
      ),
    ).toBe("ref");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/contents/orchestration/state.json?ref=deadbeef",
        "GET",
      ),
    ).toBe("stateRead");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/contents/orchestration/journal/2026-12.jsonl?ref=deadbeef",
        "GET",
      ),
    ).toBe("journalRead");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/contents/docs/plan.md?ref=deadbeef",
        "GET",
      ),
    ).toBe("otherRead");
    expect(
      classifyGithubCall("https://api.github.com/repos/a/b/git/trees", "POST"),
    ).toBe("tree");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/git/commits",
        "POST",
      ),
    ).toBe("commit");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/git/refs/heads/main",
        "PATCH",
      ),
    ).toBe("refUpdate");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/commits/deadbeef/check-runs?per_page=100",
        "GET",
      ),
    ).toBe("checkRuns");
    expect(
      classifyGithubCall("https://api.github.com/repos/a/b/pulls/5", "GET"),
    ).toBe("pullRequest");
    expect(
      classifyGithubCall(
        "https://api.github.com/repos/a/b/actions/runs/1/rerun-failed-jobs",
        "POST",
      ),
    ).toBe("other");
  });

  it("counts a 200 against its family, inside the ambient request scope", async () => {
    const tracker = new GithubRateLimitTracker();
    const inner = vi
      .fn<typeof fetch>()
      .mockResolvedValue(headersResponse({ ok: true, status: 200 }, {}));
    const wrapped = wrapFetchWithRateLimit(inner, tracker);
    await runWithRequestScope(
      { requestId: "r1", project: "a/b", place: "test" },
      async () => {
        await wrapped("https://api.github.com/repos/a/b/pulls/5");
        const counts = getRequestScope().githubCalls!;
        expect(counts.pullRequest).toBe(1);
        expect(counts.notBilled).toBe(0);
      },
    );
  });

  it("counts a 304 apart from its billed family total", async () => {
    const tracker = new GithubRateLimitTracker();
    const inner = vi
      .fn<typeof fetch>()
      .mockResolvedValue(headersResponse({ ok: false, status: 304 }, {}));
    const wrapped = wrapFetchWithRateLimit(inner, tracker);
    await runWithRequestScope(
      { requestId: "r1", project: "a/b", place: "test" },
      async () => {
        await wrapped("https://api.github.com/repos/a/b");
        const counts = getRequestScope().githubCalls!;
        expect(counts.ref).toBe(1);
        expect(counts.notBilled).toBe(1);
      },
    );
  });

  it("counts a call that throws against its family, and still rethrows", async () => {
    const tracker = new GithubRateLimitTracker();
    const err = new Error("network error");
    const inner = vi.fn<typeof fetch>().mockRejectedValue(err);
    const wrapped = wrapFetchWithRateLimit(inner, tracker);
    await runWithRequestScope(
      { requestId: "r1", project: "a/b", place: "test" },
      async () => {
        await expect(
          wrapped("https://api.github.com/repos/a/b/pulls/5"),
        ).rejects.toBe(err);
        const counts = getRequestScope().githubCalls!;
        expect(counts.pullRequest).toBe(1);
        expect(counts.notBilled).toBe(0);
      },
    );
  });

  it("counts a call made outside any request scope against nothing, and throws nothing", async () => {
    const tracker = new GithubRateLimitTracker();
    const inner = vi
      .fn<typeof fetch>()
      .mockResolvedValue(headersResponse({ ok: true, status: 200 }, {}));
    const wrapped = wrapFetchWithRateLimit(inner, tracker);
    await expect(
      wrapped("https://api.github.com/repos/a/b/pulls/5"),
    ).resolves.toMatchObject({ ok: true });
    expect(getRequestScope().githubCalls).toBeUndefined();
  });
});
