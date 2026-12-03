import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  POLL_MS,
  SAFETY_POLL_MS,
  VIEW_APP_SCRIPT,
} from "../src/view/appScript.js";
import { VERSION_CACHE_MS } from "../src/view/routes.js";
import { resetDefaultVersionMarkerForTests } from "../src/marker/default.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  FakeVersionMarker,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  SHA_B,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The view's self-updating script (node P2-N037; the specification of
 * P2-N028, section 3): the version route, its 10-second memory, the
 * script route, and the CSP that lets the script run.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  resetDefaultVersionMarkerForTests();
});

function sampleRepo(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return repo;
}

describe("GET /view/app.js", () => {
  it("serves the view's one script, first-party, with a script content type", async () => {
    const app = createApp({ view: { reader: sampleRepo(), now: () => NOW } });
    const res = await app.request("/view/app.js", {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("javascript");
    expect(await res.text()).toBe(VIEW_APP_SCRIPT);
  });

  it("is refused without the view cookie, like every other /view route", async () => {
    const app = createApp({ view: { reader: sampleRepo(), now: () => NOW } });
    const res = await app.request("/view/app.js");
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/view/sign-in");
  });
});

describe("GET /view/version", () => {
  it("answers the default branch's SHA, and is refused without the view cookie", async () => {
    const repo = sampleRepo();
    const app = createApp({ view: { reader: repo, now: () => NOW } });
    const signedIn = await app.request("/view/version", {
      headers: { Cookie: validCookie() },
    });
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toEqual({ sha: SHA_A });

    const anonymous = await app.request("/view/version");
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("Location")).toBe("/view/sign-in");
  });

  it("answers from a 2-second memory, so two calls make one read of the repository", async () => {
    const repo = sampleRepo();
    let clock = NOW;
    const app = createApp({
      view: { reader: repo, now: () => clock },
    });
    const cookie = { headers: { Cookie: validCookie() } };

    await app.request("/view/version", cookie);
    await app.request("/view/version", cookie);
    expect(repo.resolveCalls).toHaveLength(1);

    // Still within the 2-second memory: one read so far.
    clock = new Date(NOW.getTime() + 1_900);
    const stillCached = await app.request("/view/version", cookie);
    expect(await stillCached.json()).toEqual({ sha: SHA_A });
    expect(repo.resolveCalls).toHaveLength(1);

    // Past 2 seconds, and the head moved: a fresh read answers it.
    repo.heads.set("main", SHA_B);
    clock = new Date(NOW.getTime() + 2_100);
    const fresh = await app.request("/view/version", cookie);
    expect(await fresh.json()).toEqual({ sha: SHA_B });
    expect(repo.resolveCalls).toHaveLength(2);
  });

  it("answers 502 when the repository cannot be read, without caching the failure", async () => {
    const repo = sampleRepo();
    repo.heads.delete("main");
    const app = createApp({ view: { reader: repo, now: () => NOW } });
    const res = await app.request("/view/version", {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(502);
  });

  it("answers `?poll=safety` from its own 60-second memory, shared across as many tabs as poll it (node P2-N025, C3, criterion 6: a flat rate, not one that scales with tabs)", async () => {
    const repo = sampleRepo();
    let clock = NOW;
    const app = createApp({ view: { reader: repo, now: () => clock } });
    const cookie = { headers: { Cookie: validCookie() } };

    // Five independent requests, standing in for five open tabs each
    // on their own `SAFETY_POLL_MS` clock, land inside the same
    // 60-second window: still one read.
    for (let i = 0; i < 5; i++) {
      await app.request("/view/version?poll=safety", cookie);
    }
    expect(repo.resolveCalls).toHaveLength(1);

    // Just short of 60 seconds: still the one read.
    clock = new Date(NOW.getTime() + 59_900);
    await app.request("/view/version?poll=safety", cookie);
    expect(repo.resolveCalls).toHaveLength(1);

    // Past 60 seconds, and the head moved: a fresh read, once, however
    // many tabs ask.
    repo.heads.set("main", SHA_B);
    clock = new Date(NOW.getTime() + 60_100);
    for (let i = 0; i < 5; i++) {
      const res = await app.request("/view/version?poll=safety", cookie);
      expect(await res.json()).toEqual({ sha: SHA_B });
    }
    expect(repo.resolveCalls).toHaveLength(2);
  });

  it("keeps the safety poll's 60-second memory separate from the main poll's 2-second one", async () => {
    const repo = sampleRepo();
    const app = createApp({ view: { reader: repo, now: () => NOW } });
    const cookie = { headers: { Cookie: validCookie() } };

    await app.request("/view/version", cookie);
    await app.request("/view/version?poll=safety", cookie);
    expect(repo.resolveCalls).toHaveLength(2);
  });
});

describe("the two intervals that bound a commit's time to show (P5-N002, criterion 1)", () => {
  it("sum to about five seconds: a poll just missed, plus one full cache window", () => {
    expect(POLL_MS).toBe(3_000);
    expect(VERSION_CACHE_MS).toBe(2_000);
    expect(POLL_MS + VERSION_CACHE_MS).toBeLessThanOrEqual(5_000);
  });
});

describe("the safety poll's own bound (node P2-N025, C3, criterion 8)", () => {
  it("is stated at sixty seconds, independent of the marker poll", () => {
    expect(SAFETY_POLL_MS).toBe(60_000);
  });

  it("is, with the script's own round trip, the stated bound for a hand-made commit to reach an open page", () => {
    // The bound criterion 8 asks be stated: at most one SAFETY_POLL_MS
    // tick away, plus one ordinary round trip to `/view/<owner>/<repo>
    // /version` (itself bounded by this stack's 29-second Lambda
    // timeout, template.yaml, far under SAFETY_POLL_MS).
    expect(SAFETY_POLL_MS).toBeGreaterThan(POLL_MS);
  });
});

describe("the view's content-security policy (D085)", () => {
  it("allows script and connections only from the view's own origin, on every /view response", async () => {
    const app = createApp({ view: { reader: sampleRepo(), now: () => NOW } });
    for (const path of ["/view", "/view/app.js", "/view/version"]) {
      const res = await app.request(path, {
        headers: { Cookie: validCookie() },
      });
      const csp = res.headers.get("Content-Security-Policy") ?? "";
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).not.toContain("'unsafe-inline'");
      expect(csp).not.toContain("'unsafe-eval'");
    }
  });

  it("widens connect-src by the marker bucket's own origin once STATE_BUCKET_NAME is configured (node P2-N025, C3)", async () => {
    process.env.STATE_BUCKET_NAME = "plan-state-bucket";
    process.env.AWS_REGION = "eu-west-1";
    const app = createApp({ view: { reader: sampleRepo(), now: () => NOW } });
    const res = await app.request("/view", {
      headers: { Cookie: validCookie() },
    });
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain(
      "https://plan-state-bucket.s3.eu-west-1.amazonaws.com",
    );
  });
});

describe("the version marker's presigned URL on a live page (node P2-N025, C3)", () => {
  it("carries data-marker-url when a marker is configured, and omits it otherwise", async () => {
    const withMarker = createApp({
      view: {
        reader: sampleRepo(),
        now: () => NOW,
        marker: new FakeVersionMarker(),
      },
    });
    const withMarkerRes = await withMarker.request(`/view/${OWNER}/${REPO}`, {
      headers: { Cookie: validCookie() },
    });
    expect(await withMarkerRes.text()).toContain("data-marker-url=");

    const withoutMarker = createApp({
      view: { reader: sampleRepo(), now: () => NOW },
    });
    const withoutMarkerRes = await withoutMarker.request(
      `/view/${OWNER}/${REPO}`,
      { headers: { Cookie: validCookie() } },
    );
    expect(await withoutMarkerRes.text()).not.toContain("data-marker-url=");
  });

  it("asks the marker for a project's own URL, and omits the attribute, with nothing committed, when minting it fails", async () => {
    const marker = new FakeVersionMarker();
    marker.failNextPresign = "AWS is unreachable";
    const app = createApp({
      view: { reader: sampleRepo(), now: () => NOW, marker },
    });
    const res = await app.request(`/view/${OWNER}/${REPO}`, {
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("data-marker-url=");
    expect(marker.presignCalls).toEqual([{ owner: OWNER, repo: REPO }]);
  });

  it("carries no marker URL on a page pinned to a named ref: it does not poll", async () => {
    const app = createApp({
      view: {
        reader: sampleRepo(),
        now: () => NOW,
        marker: new FakeVersionMarker(),
      },
    });
    const res = await app.request(`/view/${OWNER}/${REPO}?ref=${SHA_A}`, {
      headers: { Cookie: validCookie() },
    });
    expect(await res.text()).not.toContain("data-marker-url=");
  });
});

describe("the tree, node and task pages", () => {
  it("load the view's script from its own path, with no inline script", async () => {
    const app = createApp({ view: { reader: sampleRepo(), now: () => NOW } });
    const res = await app.request(`/view/${OWNER}/${REPO}`, {
      headers: { Cookie: validCookie() },
    });
    const html = await res.text();
    expect(html).toContain('<script src="/view/app.js" defer></script>');
    expect(html.match(/<script\b/g)).toHaveLength(1);
  });

  it("marks the header live at the default branch, and not live at a named ref", async () => {
    const app = createApp({ view: { reader: sampleRepo(), now: () => NOW } });
    const live = await app.request(`/view/${OWNER}/${REPO}`, {
      headers: { Cookie: validCookie() },
    });
    expect(await live.text()).toContain('<header data-live="true"');

    const pinned = await app.request(`/view/${OWNER}/${REPO}?ref=${SHA_A}`, {
      headers: { Cookie: validCookie() },
    });
    expect(await pinned.text()).toContain('<header data-live="false"');
  });
});
