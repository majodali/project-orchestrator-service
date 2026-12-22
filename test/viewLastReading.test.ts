import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  LOW_ALLOWANCE_SHARE,
  VIEW_LOW_ALLOWANCE_SHARE,
  githubRateLimitTrackerForTests,
  isGithubAllowanceLow,
} from "../src/planRegister/defaultFetcher.js";
import { StateStore } from "../src/model/store.js";
import { SETTINGS_PATH } from "../src/settingsFile.js";
import { sampleState, stateJson, task } from "./support/states.js";
import {
  FakeCommitChecks,
  FakePullRequestDetails,
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  SHA_B,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The view answering a live page from its last reading below a
 * quarter of the GitHub allowance (node P2-N294): the gap it closes,
 * the threshold, the kept reading, the age line, and the one place a
 * write never answers from it.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  viewEnv();
  githubRateLimitTrackerForTests().resetForTests();
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  githubRateLimitTrackerForTests().resetForTests();
});

/** Primes the tracker's last-seen reading at the given remaining
 * share of a 5,000 limit (criterion 1). */
function primeAllowance(share: number): void {
  const limit = 5000;
  const remaining = Math.round(limit * share);
  githubRateLimitTrackerForTests().record({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) =>
        ({
          "x-ratelimit-remaining": String(remaining),
          "x-ratelimit-limit": String(limit),
          "x-ratelimit-reset": "1800000000",
        })[name.toLowerCase()] ?? null,
    },
  } as unknown as Response);
}

function sampleRepo(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return repo;
}

function appOver(
  repo: FakeRepository,
  extra: {
    checks?: FakeCommitChecks;
    pullRequestDetails?: FakePullRequestDetails;
    now?: () => Date;
    writer?: FakeRepository;
  } = {},
) {
  return createApp({
    view: {
      reader: repo,
      writer: extra.writer,
      now: extra.now ?? (() => NOW),
      checks: extra.checks,
      pullRequestDetails: extra.pullRequestDetails,
    },
  });
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, html: await res.text() };
}

function post(
  app: ReturnType<typeof createApp>,
  path: string,
  fields: Record<string, string>,
) {
  const body = new URLSearchParams(fields).toString();
  return app.request(path, {
    method: "POST",
    headers: {
      Cookie: validCookie(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
}

describe("the threshold (criterion 1)", () => {
  it("reads false just above a quarter and true just below it, apart from the checks' own tenth", () => {
    expect(LOW_ALLOWANCE_SHARE).toBe(0.1);
    expect(VIEW_LOW_ALLOWANCE_SHARE).toBe(0.25);
    primeAllowance(0.26);
    expect(isGithubAllowanceLow(VIEW_LOW_ALLOWANCE_SHARE)).toBe(false);
    primeAllowance(0.24);
    expect(isGithubAllowanceLow(VIEW_LOW_ALLOWANCE_SHARE)).toBe(true);
  });
});

describe("above the threshold (criterion 5)", () => {
  it("makes the same calls as always and shows no reading-age line", async () => {
    primeAllowance(0.9);
    const repo = sampleRepo();
    const { res, html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(res.status).toBe(200);
    expect(repo.resolveCalls.length).toBe(1);
    expect(repo.readCalls.length).toBeGreaterThan(0);
    expect(html).not.toContain("data-reading-taken-at");
  });

  it("costs the node page the same on a second visit too, unlike below the threshold", async () => {
    // T1266's review found the regression this test closes: above
    // the threshold the node page and panel must keep paying for
    // their own settings read every time, never reusing a prior
    // page's — only a page actually answered from the kept reading
    // (below the threshold, once warm) may reuse it.
    primeAllowance(0.9);
    const repo = sampleRepo();
    const app = appOver(repo);

    const first = await get(app, `/view/${OWNER}/${REPO}/node/P1-N003`);
    expect(first.res.status).toBe(200);
    expect(first.html).not.toContain("data-reading-taken-at");
    const callsAfterFirst = repo.resolveCalls.length + repo.readCalls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await get(app, `/view/${OWNER}/${REPO}/node/P1-N003`);
    expect(second.res.status).toBe(200);
    expect(second.html).not.toContain("data-reading-taken-at");
    const callsAfterSecond = repo.resolveCalls.length + repo.readCalls.length;
    // Above the threshold the page is never answered from the kept
    // reading, so the second visit must still cost something of its
    // own — unlike the zero-cost second request below the threshold
    // ("below the threshold, no GitHub call at all" above).
    expect(callsAfterSecond).toBeGreaterThan(callsAfterFirst);
  });
});

describe("the node panel's own settings reads (criterion 5 rework, T1273)", () => {
  // T1269's verification found that the previous rework (T1268) gave
  // the node panel's own primary read `includeSettings: true`, so it
  // fetched `orchestration/orchestrator.json` once on every live
  // request just to populate `read.settingsText` — a fetch the panel
  // then never used, since above the threshold `read.fromReading` is
  // false and the panel falls back to `bestEffortMergeRuleSetting`
  // and `bestEffortTaskLivenessSettings`, each making its own,
  // separate fetch of the same file. That is one orchestrator.json
  // read more than the panel ever made before node P2-N294 (two,
  // never three) on every single visit, above the threshold or cold.
  it("above the threshold, makes the same two settings reads per visit as before this node, never three", async () => {
    primeAllowance(0.9);
    const repo = sampleRepo();
    const app = appOver(repo, { writer: repo });

    await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N003`);
    const settingsReadsAfterFirst = repo.readCalls.filter(
      (c) => c.path === SETTINGS_PATH,
    ).length;
    expect(settingsReadsAfterFirst).toBe(2);

    await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N003`);
    const settingsReadsAfterSecond = repo.readCalls.filter(
      (c) => c.path === SETTINGS_PATH,
    ).length;
    // Above the threshold the panel never reuses a reading, so the
    // second visit costs its own two reads again, same as the first
    // — never a third for either visit.
    expect(settingsReadsAfterSecond).toBe(2 * settingsReadsAfterFirst);
  });

  it("below the threshold, once a reading is warm, costs no settings read of its own", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo, { writer: repo });

    // Warm the kept reading first, as the tree page would on an open
    // tab: its own primary read includes settings, so this is the
    // reading's only orchestrator.json read.
    await get(app, `/view/${OWNER}/${REPO}`);
    const settingsReadsAfterWarm = repo.readCalls.filter(
      (c) => c.path === SETTINGS_PATH,
    ).length;
    expect(settingsReadsAfterWarm).toBe(1);

    const { res } = await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N003`);
    expect(res.status).toBe(200);
    expect(repo.readCalls.filter((c) => c.path === SETTINGS_PATH).length).toBe(
      settingsReadsAfterWarm,
    );
  });

  it("below the threshold, the panel warms its own reading too, with no tree or node page visited first", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo, { writer: repo });

    // A cold container's first panel visit still costs its own two
    // settings reads (criterion 7), same as above the threshold, but
    // the task-liveness read's raw text now warms the kept reading on
    // the panel's own behalf (T1273): nothing else need ever have
    // read `orchestration/orchestrator.json` at this SHA first.
    await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N003`);
    const settingsReadsAfterFirst = repo.readCalls.filter(
      (c) => c.path === SETTINGS_PATH,
    ).length;
    expect(settingsReadsAfterFirst).toBe(2);

    const { res } = await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N003`);
    expect(res.status).toBe(200);
    expect(repo.readCalls.filter((c) => c.path === SETTINGS_PATH).length).toBe(
      settingsReadsAfterFirst,
    );
  });
});

describe("below the threshold, no GitHub call at all (criteria 2 and 7)", () => {
  it("reads live once in a cold container, then answers a second live request from the kept reading", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);

    const first = await get(app, `/view/${OWNER}/${REPO}`);
    expect(first.res.status).toBe(200);
    const callsAfterFirst = repo.resolveCalls.length + repo.readCalls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await get(app, `/view/${OWNER}/${REPO}`);
    expect(second.res.status).toBe(200);
    expect(repo.resolveCalls.length + repo.readCalls.length).toBe(
      callsAfterFirst,
    );
    expect(second.html).toContain(`data-sha>${SHA_A}`);
  });

  it("answers the node page the same way, with no second settings or journal read", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);

    await get(app, `/view/${OWNER}/${REPO}/node/P1-N003`);
    const callsAfterFirst = repo.resolveCalls.length + repo.readCalls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    const { res, html } = await get(app, `/view/${OWNER}/${REPO}/node/P1-N003`);
    expect(res.status).toBe(200);
    expect(repo.resolveCalls.length + repo.readCalls.length).toBe(
      callsAfterFirst,
    );
    expect(html).toContain("The part the owner reviews");
  });
});

describe("the header's check summary and a node panel's pull-request info (criterion 3)", () => {
  it("both come from the kept reading below the threshold, with no new check or pull-request-detail call", async () => {
    primeAllowance(0.1);
    const pr = "majodali/project-orchestrator-service#42";
    const state = sampleState();
    state.tasks.push(task({ id: "T900", node: "P1-N004", pr }));
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const checks = new FakeCommitChecks();
    checks.set(SHA_A, { state: "passing", failing: [] });
    const details = new FakePullRequestDetails();
    details.set(pr, { checks: [{ name: "build", conclusion: "success" }] });
    const app = appOver(repo, { checks, pullRequestDetails: details });

    const tree1 = await get(app, `/view/${OWNER}/${REPO}`);
    expect(tree1.html).toContain('data-checks="passing"');
    expect(checks.calls).toEqual([SHA_A]);

    const panel1 = await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N004`);
    expect(panel1.html).toContain(`data-pull-request="${pr}"`);
    expect(details.describeCalls.length).toBe(1);

    // Below the threshold, at the same unchanged commit: neither the
    // tree page's check read nor the panel's pull-request read makes
    // a new call.
    const tree2 = await get(app, `/view/${OWNER}/${REPO}`);
    expect(tree2.html).toContain('data-checks="passing"');
    expect(checks.calls).toEqual([SHA_A]);

    const panel2 = await get(app, `/view/${OWNER}/${REPO}/api/node/P1-N004`);
    expect(panel2.html).toContain(`data-pull-request="${pr}"`);
    expect(details.describeCalls.length).toBe(1);
  });
});

describe("the reading-age line (criterion 4)", () => {
  it("names the time the reading was taken, beside the allowance line", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);

    await get(app, `/view/${OWNER}/${REPO}`);
    const { html } = await get(app, `/view/${OWNER}/${REPO}`);
    expect(html).toContain(`data-reading-taken-at="${NOW.toISOString()}"`);
    expect(html).toContain("Answered from a reading taken");
  });
});

describe("a reading of any age (criterion 8)", () => {
  it("still answers below the threshold, with its age shown", async () => {
    primeAllowance(0.1);
    let clock = NOW;
    const repo = sampleRepo();
    const app = appOver(repo, { now: () => clock });
    // A cookie that outlives the 2-hour jump below: `now` here moves
    // with `clock`, the reading's own age, not the wall clock.
    const longCookie = validCookie(
      undefined,
      Math.floor(clock.getTime() / 1000) + 4 * 3600,
    );

    await app.request(`/view/${OWNER}/${REPO}`, {
      headers: { Cookie: longCookie },
    });
    clock = new Date(NOW.getTime() + 2 * 3_600_000);
    const res = await app.request(`/view/${OWNER}/${REPO}`, {
      headers: { Cookie: longCookie },
    });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain(`data-reading-taken-at="${NOW.toISOString()}"`);
    expect(html).toContain("2 hours old");
  });
});

describe("a new commit replaces the kept reading whole (criterion 9)", () => {
  it("never mixes an old SHA's check summary into the new one", async () => {
    const repo = sampleRepo();
    const checks = new FakeCommitChecks();
    checks.set(SHA_A, { state: "passing", failing: [] });
    checks.set(SHA_B, { state: "failing", failing: ["CI"] });
    const app = appOver(repo, { checks });

    // Above the threshold: ordinary live reads, each still keeping
    // the reading warm (criterion 9 applies to every live read, not
    // only a below-threshold one).
    primeAllowance(0.9);
    const first = await get(app, `/view/${OWNER}/${REPO}`);
    expect(first.html).toContain('data-checks="passing"');

    repo.heads.set("main", SHA_B);
    repo.setFile(SHA_B, "orchestration/state.json", stateJson(sampleState()));
    const second = await get(app, `/view/${OWNER}/${REPO}`);
    expect(second.html).toContain('data-checks="failing"');
    expect(checks.calls).toEqual([SHA_A, SHA_B]);

    // Below the threshold: answered from the kept reading, which
    // must be SHA_B's alone, with no third check call.
    primeAllowance(0.1);
    const third = await get(app, `/view/${OWNER}/${REPO}`);
    expect(third.html).toContain('data-checks="failing"');
    expect(third.html).toContain(`data-sha>${SHA_B}`);
    expect(checks.calls).toEqual([SHA_A, SHA_B]);
  });
});

describe("a write below the threshold (criteria 10 and 12)", () => {
  it("still reads the live state, never answering or deciding from a kept reading", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const app = createApp({ view: { reader: repo, store, now: () => NOW } });

    // Warm a reading first, as an open tab would have one.
    await get(app, `/view/${OWNER}/${REPO}`);
    const readCallsBeforeWrite = repo.readCalls.length;

    const res = await post(app, `/view/${OWNER}/${REPO}/decision/D001/close`, {
      chosen: "git",
    });
    expect(res.status).toBe(200);
    expect(repo.readCalls.length).toBeGreaterThan(readCallsBeforeWrite);
  });
});

describe("the version poll leaves the kept reading unchanged (criterion 10)", () => {
  it("does not refresh the kept reading even when main has actually moved", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);

    await get(app, `/view/${OWNER}/${REPO}`);
    const callsAfterFirstPage =
      repo.resolveCalls.length + repo.readCalls.length;

    // main moves to SHA_B behind the poll's back.
    repo.heads.set("main", SHA_B);
    repo.setFile(SHA_B, "orchestration/state.json", stateJson(sampleState()));

    const pollRes = await app.request(`/view/${OWNER}/${REPO}/version`, {
      headers: { Cookie: validCookie() },
    });
    expect(pollRes.status).toBe(200);
    const pollBody = (await pollRes.json()) as { sha: string };
    expect(pollBody.sha).toBe(SHA_A);
    expect(repo.resolveCalls.length + repo.readCalls.length).toBe(
      callsAfterFirstPage,
    );

    // A page answered from the reading right after the poll is still
    // SHA_A, with no new call: the poll wrote neither `keptReadings`
    // nor `versionCache`.
    const { html } = await get(app, `/view/${OWNER}/${REPO}`);
    expect(html).toContain(`data-sha>${SHA_A}`);
    expect(repo.resolveCalls.length + repo.readCalls.length).toBe(
      callsAfterFirstPage,
    );
  });
});

describe("the version route (criterion 11)", () => {
  it("answers the kept reading's SHA below the threshold, with no resolveRef call of its own", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);

    await get(app, `/view/${OWNER}/${REPO}`);
    const resolveCallsBefore = repo.resolveCalls.length;

    const res = await app.request(`/view/${OWNER}/${REPO}/version`, {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sha: string };
    expect(body.sha).toBe(SHA_A);
    expect(repo.resolveCalls.length).toBe(resolveCallsBefore);
  });
});

describe("a page at an explicit ref (criterion 13)", () => {
  it("is unaffected by a low allowance and an existing kept reading", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);

    await get(app, `/view/${OWNER}/${REPO}`);
    const resolveCallsBefore = repo.resolveCalls.length;

    const { html } = await get(app, `/view/${OWNER}/${REPO}?ref=${SHA_A}`);
    expect(repo.resolveCalls.length).toBe(resolveCallsBefore + 1);
    expect(html).not.toContain("data-reading-taken-at");
  });
});

describe("the github-calls log line (criterion 15)", () => {
  it("names whether this request was answered from the reading", async () => {
    primeAllowance(0.1);
    const repo = sampleRepo();
    const app = appOver(repo);
    const logged: Record<string, unknown>[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => {
      try {
        logged.push(JSON.parse(String(line)) as Record<string, unknown>);
      } catch {
        // Not every console.log in this run is a JSON line.
      }
    });
    try {
      await get(app, `/view/${OWNER}/${REPO}`);
      await get(app, `/view/${OWNER}/${REPO}`);
    } finally {
      spy.mockRestore();
    }
    const calls = logged.filter((l) => l.event === "github-calls");
    expect(calls.length).toBe(2);
    expect(calls[0]!.answeredFromReading).toBe(false);
    expect(calls[1]!.answeredFromReading).toBe(true);
  });
});
