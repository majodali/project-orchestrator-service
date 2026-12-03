import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { sampleState, stateJson, task } from "./support/states.js";
import {
  FAKE_VIEW_TOKEN,
  FakePullRequests,
  FakeRepository,
  FakeShowcaseFiles,
  NOW,
  NOW_SECONDS,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";
import { signShowcaseToken } from "../src/view/viewAuth.js";

/**
 * A showcase entry's own bytes (P5-N056): `GET
 * /view/<owner>/<repo>/showcase/<taskId>/<token>/<path>`, authenticated
 * by its own signed `<token>`, never the view cookie (criterion 3).
 */

const FILE_OWNER = "majodali";
const FILE_REPO = "project-orchestrator-service";
const FILE_PR = `${FILE_OWNER}/${FILE_REPO}#99`;
const HEAD_SHA = "e".repeat(40);
const MERGE_SHA = "f".repeat(40);

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function stateWithShowcase(): ReturnType<typeof sampleState> {
  const base = sampleState();
  return {
    ...base,
    tasks: [
      ...base.tasks,
      task({
        id: "T900",
        node: "P1-N006",
        pr: FILE_PR,
        showcase: [
          { title: "Layout", path: "docs/plans/p5-n050/layout.png" },
          {
            title: "Report",
            path: "docs/plans/p5-n050/report.html",
            report: true,
          },
        ],
      }),
    ],
  };
}

function repoWithShowcase(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(
    SHA_A,
    "orchestration/state.json",
    stateJson(stateWithShowcase()),
  );
  return repo;
}

function appOver(
  repo: FakeRepository,
  pullRequests: FakePullRequests,
  showcaseFiles: FakeShowcaseFiles,
) {
  return createApp({
    view: { reader: repo, pullRequests, showcaseFiles, now: () => NOW },
  });
}

// The token is scoped to the *project* repository (the URL's own
// `:owner/:repo`, where orchestration/state.json lives), exactly as
// `showcaseLinkFor` signs it in src/view/routes.ts — never to the
// showcase file's own repository, which the task's `pr` names and
// can differ from the project (as it does here, FILE_OWNER/FILE_REPO
// versus OWNER/REPO).
function tokenFor(taskId: string): string {
  return signShowcaseToken(FAKE_VIEW_TOKEN, OWNER, REPO, taskId, NOW_SECONDS);
}

function showcasePath(taskId: string, path: string, token = tokenFor(taskId)) {
  return `/view/${OWNER}/${REPO}/showcase/${taskId}/${token}/${path}`;
}

describe("GET /view/:owner/:repo/showcase/:taskId/:token/:path (P5-N056)", () => {
  it("serves a listed entry's bytes, by extension's content type, at the pull request's open head — with no view cookie", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      HEAD_SHA,
      "docs/plans/p5-n050/layout.png",
      "a picture's bytes",
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/layout.png"),
      // No Cookie header at all: the sandboxed document's own requests
      // carry none (criterion 3), so this route must not need one.
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(await res.text()).toBe("a picture's bytes");
  });

  it("serves a sibling file in the same folder as a listed entry (criterion 4)", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      HEAD_SHA,
      "docs/plans/p5-n050/sibling.png",
      "a sibling picture",
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/sibling.png"),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("a sibling picture");
  });

  it("refuses a path outside every listed entry's folder", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(FILE_OWNER, FILE_REPO, HEAD_SHA, "elsewhere.png", "x");
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(showcasePath("T900", "elsewhere.png"));
    expect(res.status).toBe(404);
  });

  it("reads the merge commit, not the open head, once the pull request is merged", async () => {
    const pullRequests = new FakePullRequests();
    pullRequests.set(FILE_PR, {
      merged: true,
      open: false,
      headSha: HEAD_SHA,
      mergeCommitSha: MERGE_SHA,
    });
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      MERGE_SHA,
      "docs/plans/p5-n050/layout.png",
      "the merged picture",
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/layout.png"),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("the merged picture");
  });

  it("refuses an expired or wrongly signed token", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      HEAD_SHA,
      "docs/plans/p5-n050/layout.png",
      "a picture",
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const expired = signShowcaseToken(
      FAKE_VIEW_TOKEN,
      OWNER,
      REPO,
      "T900",
      NOW_SECONDS - 10 * 60 * 60,
    );
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/layout.png", expired),
    );
    expect(res.status).toBe(404);
    const wrongTask = tokenFor("T901");
    const res2 = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/layout.png", wrongTask),
    );
    expect(res2.status).toBe(404);
  });

  it("refuses a file over the showcase bound", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      HEAD_SHA,
      "docs/plans/p5-n050/layout.png",
      Buffer.alloc(6 * 1024 * 1024, 1),
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/layout.png"),
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("over the");
  });

  it("isolates an HTML entry: a CSP sandbox, not the view's own policy, and no cookie or view route reachable from inside it (criterion 3)", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      HEAD_SHA,
      "docs/plans/p5-n050/report.html",
      "<!doctype html><script>document.title = document.cookie + '|' + " +
        "typeof fetch;</script>",
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/report.html"),
      { headers: { Cookie: validCookie() } },
    );
    expect(res.status).toBe(200);
    const csp = res.headers.get("Content-Security-Policy");
    expect(csp).toBe("sandbox allow-scripts");
    // The view's own fixed policy (html.ts's VIEW_SECURITY_HEADERS)
    // must not have overwritten it back to `default-src 'none'`.
    expect(csp).not.toContain("default-src");
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  });

  it("serves a non-HTML, non-SVG entry with no sandbox CSP", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    showcaseFiles.set(
      FILE_OWNER,
      FILE_REPO,
      HEAD_SHA,
      "docs/plans/p5-n050/layout.png",
      "a picture",
    );
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T900", "docs/plans/p5-n050/layout.png"),
    );
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  it("answers 404 for an unknown task", async () => {
    const pullRequests = new FakePullRequests();
    const showcaseFiles = new FakeShowcaseFiles();
    const app = appOver(repoWithShowcase(), pullRequests, showcaseFiles);
    const res = await app.request(
      showcasePath("T999", "docs/plans/p5-n050/layout.png", tokenFor("T999")),
    );
    expect(res.status).toBe(404);
  });
});
