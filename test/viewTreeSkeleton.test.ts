import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { sampleState, stateJson } from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The tree served as data (node P5-N020, X3 of the specification of
 * P5-N003, "One page, and the calls it makes" and "Terms
 * introduced"): `GET /view/<owner>/<repo>/api/tree`, the skeleton the
 * script fetches on a background update in place of the whole page.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function appOver(repo: FakeRepository) {
  return createApp({ view: { reader: repo, now: () => NOW } });
}

function treePath(owner = OWNER, repo = REPO): string {
  return `/view/${owner}/${repo}/api/tree`;
}

function sampleRepo(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return repo;
}

interface SkeletonNodeJson {
  id: string;
  title: string;
  stage: string;
  kind: string;
  parent: string | null;
  start: string;
  holdKind: string | null;
  status: string;
  quasiKind: string | null;
  own: Record<string, number>;
  below: Record<string, number>;
}

async function getTree(
  app: ReturnType<typeof createApp>,
  path = treePath(),
): Promise<{
  res: Response;
  json: { sha?: string; nodes?: SkeletonNodeJson[] };
}> {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, json: (await res.json()) as never };
}

describe("GET /view/<owner>/<repo>/api/tree", () => {
  it("answers the shown nodes without their prose: no outcome, no note, no decision text, no hold reason", async () => {
    const { res, json } = await getTree(appOver(sampleRepo()));
    expect(res.status).toBe(200);
    expect(json.sha).toBe(SHA_A);
    const ids = json.nodes!.map((n) => n.id);
    expect(ids).toEqual([
      "P1-N001",
      "P1-N002",
      "P1-N003",
      "P1-N004",
      "P1-N005",
      "P1-N006",
      "P1-N007",
      "P1-N008",
      "P2-N001",
    ]);
    const text = JSON.stringify(json);
    expect(text).not.toContain("exists and works"); // every sample outcome
    expect(text).not.toContain("Chunk 1 of the founding plan"); // a note
    expect(text).not.toContain("Which store holds the answers?"); // a decision's question
    expect(text).not.toContain("no credential"); // a hold's reason
  });

  it("names each node's class, stage, kind, parent, start and hold kind, agreeing with the tree page's own badges", async () => {
    const { json } = await getTree(appOver(sampleRepo()));
    const byId = new Map(json.nodes!.map((n) => [n.id, n]));
    // The same classes test/viewPages.test.ts's tree-rendering test
    // reads off the server-rendered badges, over the same fixture.
    const classes = [
      "in-progress",
      "done",
      "gated",
      "in-flight",
      "waiting",
      "actionable",
      "blocked",
      "gated",
      "parked",
    ];
    const ids = [
      "P1-N001",
      "P1-N002",
      "P1-N003",
      "P1-N004",
      "P1-N005",
      "P1-N006",
      "P1-N007",
      "P1-N008",
      "P2-N001",
    ];
    ids.forEach((id, i) => {
      expect(byId.get(id)!.status).toBe(classes[i]);
    });
    expect(byId.get("P1-N001")!.parent).toBeNull();
    expect(byId.get("P1-N002")!.parent).toBe("P1-N001");
    expect(byId.get("P1-N002")!.stage).toBe("done");
    expect(byId.get("P1-N003")!.holdKind).toBe("gated");
    expect(byId.get("P1-N007")!.holdKind).toBe("blocked");
    expect(byId.get("P1-N004")!.holdKind).toBeNull();
    expect(byId.get("P1-N008")!.start).toBe("approve");
  });

  it("counts the same per-ancestor statuses the tree page's flags show (two gated nodes and one open decision below the root add to the 3 the tree page's own flag shows; 1 in flight, 1 ready, 1 recently finished)", async () => {
    const { json } = await getTree(appOver(sampleRepo()));
    const root = json.nodes!.find((n) => n.id === "P1-N001")!;
    // treePage.ts's `flags()` shows "3 waiting on you below" by adding
    // these two fields (gated nodes plus open decisions), both over
    // the subtree, minus the root's own (zero: the root is itself
    // `in-progress`, carrying no decision).
    expect(root.below.owner + root.below.decisions).toBe(3);
    expect(root.below.owner).toBe(2); // P1-N003, P1-N008
    expect(root.below.decisions).toBe(1); // D001, open on P1-N003
    expect(root.below.inFlight).toBe(1);
    expect(root.below.actionable).toBe(1);
    expect(root.below.quasi).toBe(1);
    const done = json.nodes!.find((n) => n.id === "P1-N002")!;
    expect(done.own.quasi).toBe(1);
    expect(done.quasiKind).toBe("advanced");
  });

  it("answers much smaller than the whole page, over the same commit (the specification's 'One page, and the calls it makes')", async () => {
    const app = appOver(sampleRepo());
    const pageRes = await app.request("/view", {
      headers: { Cookie: validCookie() },
    });
    const pageBytes = Buffer.byteLength(await pageRes.text(), "utf8");
    const treeRes = await app.request(treePath(), {
      headers: { Cookie: validCookie() },
    });
    const treeBytes = Buffer.byteLength(await treeRes.text(), "utf8");
    console.log(
      `the whole page vs the skeleton, over the fixture: ${pageBytes} -> ${treeBytes} bytes`,
    );
    expect(treeRes.status).toBe(200);
    expect(treeBytes).toBeLessThan(pageBytes / 2);
  });

  it("answers 404 for the wrong project, the same as the node panel and changed-since", async () => {
    const { res } = await getTree(
      appOver(sampleRepo()),
      treePath("someone-else", "other-repo"),
    );
    expect(res.status).toBe(404);
  });

  it("is refused without the view cookie with a bare 401, not the 303 a document request gets", async () => {
    const app = appOver(sampleRepo());
    const res = await app.request(treePath());
    expect(res.status).toBe(401);
    expect(res.headers.get("Location")).toBeNull();
    expect(await res.text()).toBe("");
  });

  it("accepts only GET", async () => {
    const app = appOver(sampleRepo());
    const res = await app.request(treePath(), {
      method: "POST",
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(405);
  });

  it("answers at a named ref, pinned like every other page", async () => {
    const before = sampleState();
    const after = sampleState();
    after.nodes.find((n) => n.id === "P1-N006")!.stage = "executing";
    const repo = new FakeRepository();
    const SHA_B = "b".repeat(40);
    repo.heads.set("main", SHA_B);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(before));
    repo.setFile(SHA_B, "orchestration/state.json", stateJson(after));
    const { json } = await getTree(appOver(repo), `${treePath()}?ref=${SHA_A}`);
    expect(json.sha).toBe(SHA_A);
    expect(json.nodes!.find((n) => n.id === "P1-N006")!.stage).toBe(
      "specified",
    );
  });
});
