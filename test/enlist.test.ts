import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseFireSettings } from "../src/fire/settings.js";
import { importState } from "../src/model/importState.js";
import { parseMergeRuleSetting } from "../src/model/loop.js";
import {
  baseFromExistingMcpJson,
  buildClaudeMd,
  buildClaudeSettings,
  buildGuardWorkflow,
  buildMcpJson,
  buildOrchestratorJson,
  buildStarterBacklog,
  planEnlistment,
  TRIG_PLACEHOLDER,
  type PlanEnlistmentInput,
} from "../src/model/enlist.js";

/**
 * P6-N090: the pure logic behind `plan-state enlist` — what each of
 * the seven files written looks like, and what "nothing already
 * there is touched" does over every combination `planEnlistment`
 * sees. `test/cliEnlist.test.ts` drives the real CLI for the usage,
 * exit-code and end-to-end criteria this suite does not reach.
 */

const TEMPLATE_PATH = fileURLToPath(
  new URL("../docs/mcp-enlistment.template.json", import.meta.url),
);
const TEMPLATE_TEXT = readFileSync(TEMPLATE_PATH, "utf-8");

function input(
  partial: Partial<PlanEnlistmentInput> = {},
): PlanEnlistmentInput {
  return {
    project: "majodali/example",
    owner: "majodali",
    name: "example",
    base: "https://example.invalid",
    hasStateFile: false,
    hasPackageJson: false,
    existingClaudeMd: null,
    mcpTemplateText: TEMPLATE_TEXT,
    overwrite: new Set<string>(),
    appendClaudeMd: false,
    exists: () => false,
    ...partial,
  };
}

describe("buildMcpJson (criterion 4, criterion 16)", () => {
  it("equals the service's own template with only url substituted", () => {
    const written = buildMcpJson(
      TEMPLATE_TEXT,
      "https://example.invalid",
      "majodali",
      "example",
    );
    const expected = TEMPLATE_TEXT.replace(
      /"url":\s*"[^"]*"/,
      '"url": "https://example.invalid/mcp/majodali/example"',
    );
    expect(written).toBe(expected);
    // Every other field is untouched: type, headers, timeout.
    expect(JSON.parse(written)).toEqual({
      mcpServers: {
        "project-orchestrator": {
          type: "http",
          url: "https://example.invalid/mcp/majodali/example",
          headers: { Authorization: "Bearer ${MCP_AUTH_TOKEN}" },
          timeout: 30000,
        },
      },
    });
  });

  it("strips a trailing slash from the base", () => {
    const written = buildMcpJson(
      TEMPLATE_TEXT,
      "https://example.invalid/",
      "majodali",
      "example",
    );
    expect(JSON.parse(written).mcpServers["project-orchestrator"].url).toBe(
      "https://example.invalid/mcp/majodali/example",
    );
  });
});

describe("baseFromExistingMcpJson (criterion 6)", () => {
  it("reads the base out of an existing .mcp.json", () => {
    const text = buildMcpJson(
      TEMPLATE_TEXT,
      "https://example.invalid",
      "majodali",
      "example",
    );
    expect(baseFromExistingMcpJson(text)).toBe("https://example.invalid");
  });

  it("is null when there is no file, bad JSON, or the wrong shape", () => {
    expect(baseFromExistingMcpJson(null)).toBeNull();
    expect(baseFromExistingMcpJson("not json")).toBeNull();
    expect(baseFromExistingMcpJson("{}")).toBeNull();
  });
});

describe("buildClaudeSettings (criterion 5)", () => {
  it("matches majodali/project-orchestrator's own timeouts field by field", () => {
    const settings = JSON.parse(buildClaudeSettings());
    expect(settings.enableAllProjectMcpServers).toBe(true);
    const sessionStart = settings.hooks.SessionStart[0].hooks[0];
    expect(sessionStart.command).toContain("plugin/scripts/session_start.ts");
    expect(sessionStart.timeout).toBe(300);
    const postToolUse = settings.hooks.PostToolUse[0];
    expect(postToolUse.matcher).toBe("mcp__project-orchestrator__task_close");
    expect(postToolUse.hooks[0].command).toContain(
      "plugin/scripts/task_cost_hook.ts",
    );
    expect(postToolUse.hooks[0].timeout).toBe(40);
  });
});

describe("buildOrchestratorJson (criterion 7, criterion 8)", () => {
  const text = buildOrchestratorJson("majodali", "example");

  it("carries owner-approves and a disabled fire section the service's own readers accept", () => {
    expect(parseMergeRuleSetting(text)).toBe("owner-approves");
    const fire = parseFireSettings(text);
    expect(fire.enabled).toBe(false);
    const roles = fire.repositories.get("majodali/example");
    expect(roles).toBeDefined();
    expect(roles!.planner?.secret).toBe(
      "agent/project-orchestrator/example/planner",
    );
    expect(roles!.implementer?.secret).toBe(
      "agent/project-orchestrator/example/implementer",
    );
    expect(roles!.reviewer?.secret).toBe(
      "agent/project-orchestrator/example/reviewer",
    );
  });

  it("writes no trig_ identifier and no secret value", () => {
    expect(text).not.toMatch(/trig_/);
    expect(text).toContain(TRIG_PLACEHOLDER);
    expect(TRIG_PLACEHOLDER.startsWith("trig_")).toBe(false);
  });
});

describe("buildStarterBacklog (criterion 9)", () => {
  it("is read by the importer with no row left not mapped", () => {
    const { record } = importState({
      project: "majodali/example",
      register: null,
      backlog: buildStarterBacklog(),
      costLog: null,
      journal: null,
      rulings: null,
      plans: new Map(),
      acceptedPlans: {},
      exists: () => false,
      overrides: null,
    });
    expect(record.backlogNotMapped).toEqual([]);
    expect(record.backlogRows.mapped).toBe(record.backlogRows.read);
    expect(record.backlogRows.mapped).toBeGreaterThan(0);
  });
});

describe("buildGuardWorkflow (criterion 13)", () => {
  it("runs the owned-files guard and plan-state check", async () => {
    const prettier = await import("prettier");
    const text = buildGuardWorkflow();
    // Throws if the text is not valid YAML.
    await prettier.default.format(text, { parser: "yaml" });
    expect(text).toContain("check_service_owned_files.ts");
    expect(text).toContain("plan-state check");
  });
});

describe("buildClaudeMd", () => {
  it("writes the whole file when none exists", () => {
    expect(buildClaudeMd(null)).toMatch(/^# CLAUDE\.md\n\n## How work/);
  });

  it("appends to an existing file's own content", () => {
    const existing = "# CLAUDE.md\n\nProject rules.\n";
    const appended = buildClaudeMd(existing);
    expect(appended.startsWith(existing.trimEnd())).toBe(true);
    expect(appended).toContain("## How work is taken here");
  });
});

describe("planEnlistment (criterion 2, criterion 12, criterion 17)", () => {
  it("writes every entry when nothing exists yet", () => {
    const entries = planEnlistment(input());
    const paths = entries.map((e) => e.path).sort();
    expect(paths).toEqual(
      [
        ".claude/settings.json",
        ".github/workflows/orchestration-checks.yml",
        ".gitignore",
        ".mcp.json",
        "CLAUDE.md",
        "docs/backlog.md",
        "orchestration/orchestrator.json",
        "package.json",
      ].sort(),
    );
    expect(entries.every((e) => e.action === "write")).toBe(true);
  });

  it("keeps every path that already exists, and skips none of the two Node-manifest files when there is no manifest", () => {
    const entries = planEnlistment(
      input({ exists: () => true, existingClaudeMd: "# CLAUDE.md\n" }),
    );
    for (const e of entries) {
      if (e.path === "docs/backlog.md") continue; // covered below
      expect(e.action).toBe("keep");
    }
  });

  it("rewrites only a path named in --overwrite", () => {
    const entries = planEnlistment(
      input({
        exists: () => true,
        existingClaudeMd: "# CLAUDE.md\n",
        overwrite: new Set([".mcp.json"]),
      }),
    );
    const byPath = new Map(entries.map((e) => [e.path, e]));
    expect(byPath.get(".mcp.json")!.action).toBe("write");
    expect(byPath.get(".claude/settings.json")!.action).toBe("keep");
    expect(byPath.get("orchestration/orchestrator.json")!.action).toBe("keep");
  });

  it("skips package.json and .gitignore when a Node manifest already exists", () => {
    const entries = planEnlistment(input({ hasPackageJson: true }));
    const byPath = new Map(entries.map((e) => [e.path, e]));
    expect(byPath.get("package.json")!.action).toBe("skip");
    expect(byPath.get(".gitignore")!.action).toBe("skip");
  });

  it("keeps docs/backlog.md, naming the state file, once one exists — written only before it does", () => {
    const withState = planEnlistment(input({ hasStateFile: true }));
    const backlogWithState = withState.find(
      (e) => e.path === "docs/backlog.md",
    )!;
    expect(backlogWithState.action).toBe("keep");
    expect(backlogWithState.reason).toContain("orchestration/state.json");

    const withoutState = planEnlistment(input({ hasStateFile: false }));
    const backlogWithoutState = withoutState.find(
      (e) => e.path === "docs/backlog.md",
    )!;
    expect(backlogWithoutState.action).toBe("write");
  });

  it("writes no vendored file", () => {
    const entries = planEnlistment(input());
    expect(entries.some((e) => e.path.startsWith("plugin/"))).toBe(false);
    expect(entries.some((e) => e.path.startsWith(".claude/agents/"))).toBe(
      false,
    );
  });

  it("appends CLAUDE.md only under --append-claude-md, otherwise keeps it and prints the block", () => {
    const existing = "# CLAUDE.md\n\nProject rules.\n";
    const kept = planEnlistment(
      input({ exists: () => true, existingClaudeMd: existing }),
    ).find((e) => e.path === "CLAUDE.md")!;
    expect(kept.action).toBe("keep");
    expect(kept.reason).toContain("## How work is taken here");

    const appended = planEnlistment(
      input({
        exists: () => true,
        existingClaudeMd: existing,
        appendClaudeMd: true,
      }),
    ).find((e) => e.path === "CLAUDE.md")!;
    expect(appended.action).toBe("write");
    expect(appended.content).toContain(existing.trim());
    expect(appended.content).toContain("## How work is taken here");
  });
});
