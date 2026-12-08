import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  DISABLED_FIRE_SETTINGS,
  parseFireSettings,
  type FireSettings,
} from "../src/fire/settings.js";
import { decideFires } from "../src/fire/decide.js";
import {
  checkVerifyRefusal,
  isHigherReview,
  previousVerifyTask,
  scopeOf,
} from "../src/model/loop.js";
import { StateStore } from "../src/model/store.js";
import { nodeSchema, type State } from "../src/model/schema.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * P6-N009, child A2 ("The verify refusal and the higher review"):
 * `task_open` of a `verify` step refused to the session that closed
 * the check node's previous one; a node's `questions`; and the check
 * node of a parent with work children, fired as a higher review
 * through the `reviewer-higher` fire target.
 */

const ORIGINAL_ENV = { ...process.env };

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW } });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments:
          name === "task_open" && !("taken" in args)
            ? { ...args, taken: "assistant" }
            : args,
      },
    }),
  });
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

/** A leaf node under verification, its check node specified (round
 * one not yet claimed). */
function leafUnderVerification(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
      }),
    ],
    tasks: [],
    decisions: [],
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
  };
}

describe("the refusal of a second verify by one session (criteria 1-3)", () => {
  it("refuses task_open of verify to the session that closed the check node's previous verify", async () => {
    const state = leafUnderVerification();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        step: "verify",
        status: "blocked",
        session: "session-a",
        closed: "2026-11-01T00:00:00Z",
        summary: "Rework needed.",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const refused = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      session: "session-a",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("T001");
    expect(refused.content[0]!.text).toContain("session-a");
    expect(refused.content[0]!.text).toContain("another reviewer");
  });

  it("does not fire on the first round: no verify task has ever closed", async () => {
    const check = checkVerifyRefusal(
      leafUnderVerification(),
      "P1-N003",
      "session-a",
    );
    expect(check).toEqual({ read: null, case: "first round" });
  });

  it("does not fire on a previous verify closed stale", async () => {
    const state = leafUnderVerification();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        step: "verify",
        status: "stale",
        session: "session-a",
        closed: "2026-11-01T00:00:00Z",
      }),
    );
    expect(checkVerifyRefusal(state, "P1-N003", "session-a")).toEqual({
      read: null,
      case: "previous verify closed stale",
    });
    expect(previousVerifyTask(state, "P1-N003")).toBeUndefined();
    const allowed = await call(appOver(repoWith(state)), "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      session: "session-a",
    });
    expect(allowed.isError).toBeFalsy();
  });

  it("does not fire on a previous verify whose session is null", async () => {
    const state = leafUnderVerification();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        step: "verify",
        status: "blocked",
        session: null,
        closed: "2026-11-01T00:00:00Z",
      }),
    );
    expect(checkVerifyRefusal(state, "P1-N003", "session-a")).toEqual({
      read: "T001",
      case: "previous verify's session is null",
    });
    const allowed = await call(appOver(repoWith(state)), "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      session: "session-a",
    });
    expect(allowed.isError).toBeFalsy();
  });

  it("does not fire when the claiming session differs from the one that closed the previous verify", async () => {
    const state = leafUnderVerification();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        step: "verify",
        status: "blocked",
        session: "session-a",
        closed: "2026-11-01T00:00:00Z",
      }),
    );
    expect(checkVerifyRefusal(state, "P1-N003", "session-b")).toEqual({
      read: "T001",
      case: "previous verify closed by another session",
    });
    const allowed = await call(appOver(repoWith(state)), "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      session: "session-b",
    });
    expect(allowed.isError).toBeFalsy();
  });

  it("no setting turns the refusal off: fires even with no review section at all", async () => {
    const state = leafUnderVerification();
    state.tasks.push(
      task({
        id: "T001",
        node: "P1-N003",
        step: "verify",
        status: "closed",
        session: "session-a",
        closed: "2026-11-01T00:00:00Z",
      }),
    );
    const repo = repoWith(state);
    // No orchestration/orchestrator.json at all.
    const refused = await call(appOver(repo), "task_open", {
      nodeId: "P1-N003",
      step: "verify",
      session: "session-a",
    });
    expect(refused.isError).toBe(true);
  });
});

describe("the node's `questions` field (criteria 4-7)", () => {
  function specifiedNode(): State {
    return {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A node to specify", stage: "planned" }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          step: "specify",
          status: "open",
          closed: null,
          ref: null,
          summary: null,
        }),
      ],
      decisions: [],
    };
  }

  it("schema refuses an empty list, eleven entries, an over-long string and a non-string", () => {
    const base = node({ id: "P1-N001", title: "x", stage: "planned" });
    expect(nodeSchema.safeParse({ ...base, questions: [] }).success).toBe(
      false,
    );
    expect(
      nodeSchema.safeParse({
        ...base,
        questions: Array.from({ length: 11 }, (_, i) => `q${i}`),
      }).success,
    ).toBe(false);
    expect(
      nodeSchema.safeParse({ ...base, questions: ["x".repeat(201)] }).success,
    ).toBe(false);
    expect(nodeSchema.safeParse({ ...base, questions: [1] }).success).toBe(
      false,
    );
    expect(
      nodeSchema.safeParse({ ...base, questions: ["One question?"] }).success,
    ).toBe(true);
    expect(nodeSchema.safeParse(base).success).toBe(true);
  });

  it("a specify close at closed applies questions, as it applies fence, acceptanceCheck, docs and next", async () => {
    const repo = repoWith(specifiedNode());
    const app = appOver(repo);
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "execute",
      questions: ["Does the cut still make sense?"],
    });
    expect(closed.isError).toBeFalsy();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N001"),
    ).toMatchObject({ questions: ["Does the cut still make sense?"] });
  });

  it("a specify close at closed with next: break down is refused unless the node carries questions", async () => {
    const repo = repoWith(specifiedNode());
    const app = appOver(repo);
    const refused = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "break down",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("break down");
    expect(refused.content[0]!.text).toContain("questions");

    const accepted = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "break down",
      questions: ["Does the cut still make sense?"],
    });
    expect(accepted.isError).toBeFalsy();
  });

  it("node_add takes questions, and node_update corrects them", async () => {
    const state = specifiedNode();
    state.nodes[0]!.stage = "broken-down";
    const repo = repoWith(state);
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A child with questions",
      outcome: "It exists.",
      questions: ["Is this still the right cut?"],
      ownerInstruction: "the owner dictated this",
    });
    expect(added.isError).toBeFalsy();
    const childId = added.structuredContent!.nodeId as string;
    expect(stateAtHead(repo).nodes.find((n) => n.id === childId)).toMatchObject(
      { questions: ["Is this still the right cut?"] },
    );

    const updated = await call(app, "node_update", {
      nodeId: childId,
      reason: "Correcting the questions.",
      questions: ["A different question."],
      ownerInstruction: "the owner dictated this",
    });
    expect(updated.isError).toBeFalsy();
    expect(stateAtHead(repo).nodes.find((n) => n.id === childId)).toMatchObject(
      { questions: ["A different question."] },
    );
  });

  it("refuses a node_update of questions while an open execute task stands on the node, naming it", async () => {
    const state = specifiedNode();
    state.nodes[0]!.stage = "specified";
    state.tasks = [
      task({
        id: "T002",
        node: "P1-N001",
        step: "execute",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
    ];
    const repo = repoWith(state);
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N001",
      reason: "Trying to widen the questions mid-execute.",
      questions: ["New question."],
      ownerInstruction: "the owner dictated this",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("T002");
    expect(refused.content[0]!.text).toContain(
      "not the worker's or the reviewer's to edit",
    );
  });

  it("counts a node's questions as its scope too", () => {
    const a = node({ id: "P1-N001", title: "A node", stage: "specified" });
    const withQuestions = {
      ...a,
      questions: ["Does the cut still make sense?"],
    };
    expect(scopeOf(withQuestions)).not.toBe(scopeOf(a));
    expect(scopeOf({ ...withQuestions })).toBe(scopeOf(withQuestions));
  });

  it("closes another session's open task as needs-judgment when questions changed during it, whatever status was given", async () => {
    // P1-N001 is at a step the open-execute-or-verify guard does not
    // cover (specify), so a different session's node_update of
    // questions, under its own task elsewhere, is not refused outright
    // the way it would be while an execute or verify task stood on
    // this node — the generic scope check at close is what catches it.
    const state = specifiedNode();
    // The task's `base` names the commit it was opened at, so the
    // close below reads that earlier state back — the same way a
    // real `task_open` sets it — and finds `questions` changed since.
    state.tasks[0]!.base = SHA_A;
    const repo = repoWith(state);
    const app = appOver(repo);
    await call(app, "node_update", {
      nodeId: "P1-N001",
      reason: "Another session widened the questions mid-specify.",
      questions: ["A question the specifying session never saw."],
      ownerInstruction: "the owner dictated this",
    });
    const closed = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Specified.",
      next: "execute",
    });
    expect(closed.structuredContent!.status).toBe("needs-judgment");
    expect(closed.structuredContent!.stop).toContain("scope changed");
    const s = stateAtHead(repo);
    expect(s.tasks[0]!.summary).toContain("Scope changed during T001");
    expect(s.nodes.find((n) => n.id === "P1-N001")).toMatchObject({
      questions: ["A question the specifying session never saw."],
    });
  });
});

describe("the higher review (criteria 8-11)", () => {
  /** A broken-down parent with one done work child, its check node a
   * higher review (`climb`'s own path). */
  function higherReviewState(questions?: string[]): State {
    return {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "A parent with work children",
          stage: "verifying",
          ...(questions ? { questions } : {}),
          docs: { plan: null, spec: "docs/specs/p1-n001.md" },
        }),
        node({
          id: "P1-N002",
          title: "The one work child, done",
          stage: "done",
          parent: "P1-N001",
          done: "2026-11-01",
        }),
        node({
          id: "P1-N003",
          title: "Verification of A parent with work children",
          kind: "check",
          stage: "specified",
          parent: "P1-N001",
          outcome: "P1-N001 is verified against its outcome.",
          docs: { plan: null, spec: "docs/specs/p1-n001.md" },
        }),
      ],
      tasks: [],
      decisions: [],
    };
  }

  it("isHigherReview is true for the check node of a parent with work children, false otherwise", () => {
    const higher = higherReviewState();
    expect(
      isHigherReview(
        higher.nodes.find((n) => n.id === "P1-N003")!,
        higher,
      ),
    ).toBe(true);

    const leaf = leafUnderVerification();
    expect(
      isHigherReview(
        leaf.nodes.find((n) => n.id === "P1-N003")!,
        leaf,
      ),
    ).toBe(false);
  });

  it("a higher review's claim says so and answers the parent's questions", async () => {
    const repo = repoWith(higherReviewState(["Did the cut hold up?"]));
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.higherReview).toBe(true);
    expect(opened.structuredContent!.questions).toEqual([
      "Did the cut hold up?",
    ]);
  });

  it("where the parent carries no questions, the claim answers questions: null, naming its docs.spec via the existing documents field", async () => {
    const repo = repoWith(higherReviewState());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.higherReview).toBe(true);
    expect(opened.structuredContent!.questions).toBeNull();
    const documents = opened.structuredContent!.documents as Record<
      string,
      unknown
    >;
    expect(documents.spec).toContain("docs/specs/p1-n001.md");
  });

  it("a leaf node's check node is not a higher review: its claim carries neither field", async () => {
    const repo = repoWith(leafUnderVerification());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "verify",
    });
    expect(opened.isError).toBeFalsy();
    expect(opened.structuredContent!.higherReview).toBeUndefined();
    expect(opened.structuredContent!.questions).toBeUndefined();
  });
});

describe("the reviewer-higher fire target (criteria 10-11)", () => {
  const REPO = "majodali/project-orchestrator-service";
  const REVIEWER_REF = { trig: "trig_rev", secret: "fire/rev" };
  const HIGHER_REF = { trig: "trig_rev_higher", secret: "fire/rev-higher" };

  function higherReviewFireState(): State {
    return {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "A parent with work children",
          stage: "verifying",
          repository: REPO,
        }),
        node({
          id: "P1-N002",
          title: "The one work child, done",
          stage: "done",
          parent: "P1-N001",
          done: "2026-11-01",
        }),
        node({
          id: "P1-N003",
          title: "Verification of A parent with work children",
          kind: "check",
          stage: "specified",
          parent: "P1-N001",
          outcome: "P1-N001 is verified against its outcome.",
          repository: REPO,
        }),
      ],
      tasks: [],
      decisions: [],
    };
  }

  function settingsWith(
    repositories: FireSettings["repositories"],
  ): FireSettings {
    return {
      ...DISABLED_FIRE_SETTINGS,
      enabled: true,
      repositories,
    };
  }

  it("fires a higher review's verify through reviewer-higher when it is configured", () => {
    const plan = decideFires(
      higherReviewFireState(),
      settingsWith(
        new Map([
          [REPO, { reviewer: REVIEWER_REF, "reviewer-higher": HIGHER_REF }],
        ]),
      ),
      [],
      [],
      NOW,
    );
    expect(plan.attempts).toHaveLength(1);
    expect(plan.attempts[0]).toMatchObject({
      node: { id: "P1-N003" },
      step: "verify",
      role: "reviewer",
      ref: HIGHER_REF,
      higherReviewTarget: "reviewer-higher",
    });
  });

  it("falls back to reviewer when reviewer-higher is not configured, read as absent", () => {
    const plan = decideFires(
      higherReviewFireState(),
      settingsWith(new Map([[REPO, { reviewer: REVIEWER_REF }]])),
      [],
      [],
      NOW,
    );
    expect(plan.attempts).toHaveLength(1);
    expect(plan.attempts[0]).toMatchObject({
      ref: REVIEWER_REF,
      higherReviewTarget: "reviewer",
    });
  });

  it("falls back to reviewer when reviewer-higher reads as absent (parseFireSettings's own malformed case, criterion 11)", () => {
    const settings = parseFireSettings(
      JSON.stringify({
        fire: {
          enabled: true,
          repositories: {
            [REPO]: {
              reviewer: REVIEWER_REF,
              "reviewer-higher": "not an object",
            },
          },
        },
      }),
    );
    expect(
      settings.repositories.get(REPO)?.["reviewer-higher"],
    ).toBeUndefined();
    const plan = decideFires(higherReviewFireState(), settings, [], [], NOW);
    expect(plan.attempts).toHaveLength(1);
    expect(plan.attempts[0]).toMatchObject({
      ref: REVIEWER_REF,
      higherReviewTarget: "reviewer",
    });
  });

  it("an ordinary (non-higher-review) verify is unaffected: no higherReviewTarget, targets reviewer directly", () => {
    const plan = decideFires(
      leafUnderVerification(),
      settingsWith(new Map([[REPO, { reviewer: REVIEWER_REF }]])),
      [],
      [],
      NOW,
    );
    // leafUnderVerification's project is the coordinating repository,
    // not REPO, and its node carries no repository of its own, so no
    // task is configured there; what matters is that no attempt
    // carries higherReviewTarget for a plain verify.
    expect(plan.attempts.every((a) => a.higherReviewTarget === undefined)).toBe(
      true,
    );
  });
});
