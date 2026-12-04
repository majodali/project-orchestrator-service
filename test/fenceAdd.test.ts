import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import {
  checkState,
  fenceAdmissionProblem,
  fenceChain,
  matchesFencePattern,
  resolveFencePure,
} from "../src/model/check.js";
import { insideFence, resolveFence } from "../src/model/fences.js";
import { renderPlan } from "../src/model/render.js";
import {
  fencePatternProblem,
  rootFenceSchema,
  derivedFenceSchema,
  fenceSchema,
  stateSchema,
  type State,
} from "../src/model/schema.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { decision, node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The fence registry and its narrowing rule (P6-N005, child A1,
 * P6-N019): the schema, the matcher, resolution, the admission rule,
 * `fence_add` and the four invariants. A node's own `fence` field is
 * child A2's.
 */

const ORIGINAL_ENV = { ...process.env };

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
    ],
    decisions: [],
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
  });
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
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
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

describe("the pattern and the record's two kinds (criteria 1, 2)", () => {
  it("refuses a pattern with a leading /, a backslash, a .. segment, or that is empty", () => {
    expect(fencePatternProblem("/docs")).toContain("leading /");
    expect(fencePatternProblem("a\\b")).toContain("\\");
    expect(fencePatternProblem("a/../b")).toContain(".. segment");
    expect(fencePatternProblem("")).toContain("empty");
    expect(fencePatternProblem("docs/**")).toBeNull();
  });

  it("refuses { } ( ) [ ] anywhere, and ! after the first character", () => {
    for (const bad of ["a{b}", "a(b)", "a[b]"]) {
      expect(fencePatternProblem(bad)).not.toBeNull();
    }
    expect(fencePatternProblem("a!b")).toContain("!");
    expect(fencePatternProblem("!docs/**")).toBeNull();
  });

  it("refuses a root fence of only excluding patterns", () => {
    const result = rootFenceSchema.safeParse({
      patterns: ["!docs/**"],
      derivesFrom: null,
    });
    expect(result.success).toBe(false);
  });

  it("accepts a well-formed root fence", () => {
    const result = rootFenceSchema.safeParse({
      patterns: ["src/**", "!src/**/*.test.ts"],
      derivesFrom: null,
    });
    expect(result.success).toBe(true);
  });

  it("refuses a record that is both kinds (patterns and a non-null derivesFrom)", () => {
    const result = fenceSchema.safeParse({
      patterns: ["src/**"],
      derivesFrom: "orchestrator-repo",
    });
    expect(result.success).toBe(false);
  });

  it("refuses a record that is neither kind", () => {
    const result = fenceSchema.safeParse({ note: "nothing here" });
    expect(result.success).toBe(false);
  });

  it("accepts a well-formed derived fence", () => {
    const result = derivedFenceSchema.safeParse({
      derivesFrom: "orchestrator-repo",
      select: ["src/model/"],
    });
    expect(result.success).toBe(true);
  });
});

describe("the matcher (criterion 3)", () => {
  const table: Array<[string, string, boolean]> = [
    ["*.md", "readme.md", true],
    ["*.md", "a/readme.md", false],
    ["a/?.md", "a/x.md", true],
    ["a/?.md", "a/xx.md", false],
    ["src/**", "src/model/schema.ts", true],
    ["src/**", "srcx/schema.ts", false],
    ["docs/", "docs/plans/x.md", true],
    ["docs/", "other/x.md", false],
    ["docs/plan.md", "docs/plan.md", true],
    ["docs/plan.md", "docs/other.md", false],
    ["!src/**/*.test.ts", "src/model/schema.test.ts", true],
    ["!src/**/*.test.ts", "src/model/schema.ts", false],
    [".github/**", ".github/workflows/ci.yml", true],
    [".github/**", "other/.github/workflows/ci.yml", false],
  ];
  for (const [pattern, path, expected] of table) {
    it(`${pattern} against ${path} is ${expected}`, () => {
      expect(matchesFencePattern(path, pattern)).toBe(expected);
    });
  }
});

describe("resolution (criterion 4)", () => {
  function withFences(fences: State["fences"]): State {
    return { ...plan(), fences };
  }

  it("resolves a two-step derivesFrom chain's include and exclude", () => {
    const state = withFences({
      root: { patterns: ["src/**", "!src/**/*.test.ts"], derivesFrom: null },
      mid: { derivesFrom: "root", select: ["src/model/"] },
      leaf: { derivesFrom: "mid", exclude: ["src/model/schema.ts"] },
    });
    const resolved = resolveFencePure(state, "leaf");
    expect(resolved).toEqual({
      include: ["src/model/"],
      exclude: ["src/**/*.test.ts", "src/model/schema.ts"],
      roles: null,
    });
  });

  it("insideFence matches include minus exclude", () => {
    const resolved = {
      include: ["src/**"],
      exclude: ["src/**/*.test.ts"],
      roles: null,
    };
    expect(insideFence("src/model/schema.ts", resolved)).toBe(true);
    expect(insideFence("src/model/schema.test.ts", resolved)).toBe(false);
    expect(insideFence("README.md", resolved)).toBe(false);
  });
});

describe("the admission rule (criterion 5)", () => {
  const parentInclude = ["src/model/", "src/view/**"];

  it("admits an entry identical to a parent include entry", () => {
    expect(fenceAdmissionProblem("src/view/**", parentInclude)).toBeNull();
  });

  it("admits a literal path beneath a literal directory entry", () => {
    expect(
      fenceAdmissionProblem("src/model/schema.ts", parentInclude),
    ).toBeNull();
  });

  it("refuses a glob not identical to a parent entry", () => {
    expect(
      fenceAdmissionProblem("src/view/*.ts", parentInclude),
    ).not.toBeNull();
  });

  it("refuses a literal path beneath a glob entry", () => {
    expect(
      fenceAdmissionProblem("src/view/parts/a.ts", parentInclude),
    ).not.toBeNull();
  });
});

describe("roles (criterion 6)", () => {
  it("refuses a role outside the three at the schema", () => {
    const result = rootFenceSchema.safeParse({
      patterns: ["src/**"],
      derivesFrom: null,
      roles: ["owner"],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a subset and inherits when absent", () => {
    const state: State = {
      ...plan(),
      fences: {
        root: {
          patterns: ["src/"],
          derivesFrom: null,
          roles: ["implementer", "reviewer"],
        },
        narrow: { derivesFrom: "root", select: ["src/model/"] },
      },
    };
    expect(
      checkState(state).findings.filter((f) => f.severity === "violation"),
    ).toHaveLength(0);
    expect(resolveFencePure(state, "narrow")!.roles).toEqual([
      "implementer",
      "reviewer",
    ]);
  });

  it("refuses a derived fence whose roles are not a subset of its parent's", () => {
    const state: State = {
      ...plan(),
      fences: {
        root: { patterns: ["src/"], derivesFrom: null, roles: ["implementer"] },
        narrow: {
          derivesFrom: "root",
          select: ["src/model/"],
          roles: ["reviewer"],
        },
      },
    };
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(
      findings.some((f) => f.invariant === 15 && f.subject === "narrow"),
    ).toBe(true);
  });
});

describe("the four invariants (criterion 10)", () => {
  function withFences(fences: State["fences"]): State {
    return { ...plan(), fences };
  }

  it("invariant 13: derivesFrom names a key of fences", () => {
    const state = withFences({ leaf: { derivesFrom: "ghost", select: [] } });
    const findings = checkState(state).findings;
    expect(
      findings.some((f) => f.invariant === 13 && f.message.includes("ghost")),
    ).toBe(true);
  });

  it("invariant 14: every chain of derivesFrom reaches a root, with no cycle", () => {
    const state = withFences({
      "cycle-a": { derivesFrom: "cycle-b" },
      "cycle-b": { derivesFrom: "cycle-a" },
    } as State["fences"]);
    const findings = checkState(state).findings;
    expect(findings.some((f) => f.invariant === 14)).toBe(true);
    expect(fenceChain(state, "cycle-a")).toBeNull();
  });

  it("invariant 15: a derived fence's select is admitted by its parent", () => {
    const state = withFences({
      root: { patterns: ["src/model/"], derivesFrom: null },
      leaf: { derivesFrom: "root", select: ["src/view/parts/a.ts"] },
    });
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(
      findings.some((f) => f.invariant === 15 && f.subject === "leaf"),
    ).toBe(true);
  });

  it("a state file with a valid registry passes with no violation", () => {
    const state = withFences({
      root: { patterns: ["src/", "!src/**/*.test.ts"], derivesFrom: null },
      narrow: { derivesFrom: "root", select: ["src/model/"] },
    });
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(findings).toHaveLength(0);
  });
});

describe("fence_add (criteria 7, 8, 9, 12)", () => {
  it("is refused with no open task and no owner's instruction, and commits nothing", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "orchestrator-repo",
      patterns: ["src/**"],
      ownerInstruction: undefined,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(
      "refused: this write is not under a task",
    );
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses a root fence with neither ownerInstruction nor approvedBy", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "orchestrator-repo",
      patterns: ["src/**"],
      task: "T001",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("ownerInstruction or approvedBy");
    expect(repo.commits).toHaveLength(0);
  });

  it("accepts a root fence with ownerInstruction, and journals it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "orchestrator-repo",
      patterns: ["src/**", "!src/**/*.test.ts"],
      task: "T001",
      ownerInstruction: "add the repo-wide fence",
      session: "session one",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).fences!["orchestrator-repo"]).toEqual({
      patterns: ["src/**", "!src/**/*.test.ts"],
      derivesFrom: null,
      note: null,
    });
    const events = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { task: string | null; note: string });
    expect(events.at(-1)!.note).toContain("fence_add orchestrator-repo");
    expect(events.at(-1)!.note).toContain("ownerInstruction");
  });

  it("accepts a root fence with approvedBy naming a closed decision", async () => {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D429",
        node: null,
        question: "Approve the repo-wide fence?",
        chosen: "these patterns",
        decided: "2026-12-03",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "orchestrator-repo",
      patterns: ["src/**"],
      task: "T001",
      approvedBy: "D429",
    });
    expect(result.isError).toBeUndefined();
    expect(
      stateAtHead(repo).fences!["orchestrator-repo"]!.derivesFrom,
    ).toBeNull();
  });

  it("refuses approvedBy naming an open decision, naming it", async () => {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D429",
        node: null,
        question: "Approve?",
        default: "yes",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "orchestrator-repo",
      patterns: ["src/**"],
      task: "T001",
      approvedBy: "D429",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("D429");
    expect(result.content[0]!.text).toContain("still open");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses approvedBy naming an unknown decision, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "orchestrator-repo",
      patterns: ["src/**"],
      task: "T001",
      approvedBy: "D999",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("D999");
    expect(repo.commits).toHaveLength(0);
  });

  it("accepts a derived fence with neither ownerInstruction nor approvedBy", async () => {
    const state = plan();
    state.fences = { root: { patterns: ["src/"], derivesFrom: null } };
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "fence_add", {
      name: "narrow",
      derivesFrom: "root",
      select: ["src/model/"],
      task: "T001",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).fences!.narrow).toEqual({
      derivesFrom: "root",
      select: ["src/model/"],
      note: null,
    });
  });

  it("refuses a name already in the registry, naming it, with nothing committed", async () => {
    const state = plan();
    state.fences = { root: { patterns: ["src/**"], derivesFrom: null } };
    const repo = repoWith(state);
    const app = appOver(repo);
    const before = repo.commits.length;
    const result = await call(app, "fence_add", {
      name: "root",
      patterns: ["docs/**"],
      task: "T001",
      ownerInstruction: "try to redefine it",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("root");
    expect(result.content[0]!.text).toContain("already exists");
    expect(repo.commits).toHaveLength(before);
  });

  it("refuses an admission-rule violation at the write, with nothing committed", async () => {
    const state = plan();
    state.fences = { root: { patterns: ["src/model/"], derivesFrom: null } };
    const repo = repoWith(state);
    const app = appOver(repo);
    const before = repo.commits.length;
    const result = await call(app, "fence_add", {
      name: "narrow",
      derivesFrom: "root",
      select: ["src/view/parts/a.ts"],
      task: "T001",
    });
    expect(result.isError).toBe(true);
    expect(repo.commits).toHaveLength(before);
  });
});

describe("plan_read answers the registry (criterion 11)", () => {
  it("answers each name with its kind, bare", async () => {
    const state = plan();
    state.fences = {
      root: { patterns: ["src/"], derivesFrom: null },
      narrow: { derivesFrom: "root", select: ["src/model/"] },
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "plan_read");
    const content = result.structuredContent as {
      fences: Array<{ name: string; kind: string }>;
    };
    expect(content.fences).toEqual(
      expect.arrayContaining([
        { name: "root", kind: "root" },
        { name: "narrow", kind: "derived" },
      ]),
    );
  });

  it("answers one fence's record and its resolved include/exclude/roles", async () => {
    const state = plan();
    state.fences = {
      root: { patterns: ["src/", "!src/**/*.test.ts"], derivesFrom: null },
      narrow: { derivesFrom: "root", select: ["src/model/"] },
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const result = await call(app, "plan_read", { fence: "narrow" });
    const content = result.structuredContent as {
      fence: {
        name: string;
        derivesFrom: string;
        resolved: { include: string[]; exclude: string[] };
      };
    };
    expect(content.fence.name).toBe("narrow");
    expect(content.fence.derivesFrom).toBe("root");
    expect(content.fence.resolved).toEqual({
      include: ["src/model/"],
      exclude: ["src/**/*.test.ts"],
      roles: null,
    });
  });

  it("refuses an unknown fence, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "plan_read", { fence: "ghost" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("ghost");
  });
});

describe("render is unchanged by a registry (criterion 13)", () => {
  it("renderPlan's output does not depend on `fences`", () => {
    const bare = plan();
    const withFences: State = {
      ...bare,
      fences: { root: { patterns: ["src/**"], derivesFrom: null } },
    };
    expect(renderPlan(withFences)).toBe(renderPlan(bare));
  });

  it("a state file with a registry still validates against the schema", () => {
    const state: State = {
      ...plan(),
      fences: {
        root: { patterns: ["src/"], derivesFrom: null, roles: ["implementer"] },
        narrow: {
          derivesFrom: "root",
          select: ["src/model/"],
          exclude: ["src/model/schema.ts"],
        },
      },
    };
    const parsed = stateSchema.safeParse(state);
    expect(parsed.success).toBe(true);
  });
});

describe("resolveFence (the throwing API)", () => {
  it("throws NotFoundError on an unknown name", () => {
    expect(() => resolveFence(plan(), "ghost")).toThrow(/no fence ghost/);
  });
});
