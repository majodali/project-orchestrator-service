/**
 * `plan-state enlist`: writes an incoming repository's enlistment
 * files and a starter Backlog in one pass (the enlistment-command
 * plan, docs/plans/p6-n089-enlistment-command.md). Pure: every content
 * builder here is a function of its inputs, never the file system;
 * `cli.ts` reads what already exists, calls `planEnlistment`, and
 * writes what the plan says to write.
 *
 * Nothing here writes a vendored file (`plugin/`, `.claude/agents/`):
 * those arrive through the generator (P6-N088), never this command.
 * Nothing here writes a secret value: the fire section's `trig` is
 * always `TRIG_PLACEHOLDER`, never a real identifier.
 */

export type EnlistAction = "write" | "keep" | "skip" | "failed";

export interface EnlistEntry {
  path: string;
  action: EnlistAction;
  reason: string;
  /** Present when `action` is `"write"`: the content to write. Once a
   * write fails, `cli.ts` moves the entry to `"failed"` and clears
   * this, since nothing more will be written for it. */
  content?: string;
}

export interface PlanEnlistmentInput {
  /** `<owner>/<name>`, already validated. */
  project: string;
  owner: string;
  name: string;
  /** The service's base URL, no trailing slash. */
  base: string;
  /** Whether `orchestration/state.json` already exists (criterion 17). */
  hasStateFile: boolean;
  /** Whether `package.json` already exists (D787). */
  hasPackageJson: boolean;
  /** `CLAUDE.md`'s current text, or `null` when absent. */
  existingClaudeMd: string | null;
  /** `docs/mcp-enlistment.template.json`'s raw text, read from this
   * package's own install root (RU-012: one canonical copy). */
  mcpTemplateText: string;
  /** Paths named on `--overwrite`, repeatable. */
  overwrite: ReadonlySet<string>;
  /** `--append-claude-md`: appends to an existing `CLAUDE.md` instead
   * of only printing the block for the session to place. */
  appendClaudeMd: boolean;
  /** Whether a relative path already exists under the target checkout. */
  exists: (relativePath: string) => boolean;
}

/** Never a real scheduled-task identifier: those are always prefixed
 * `trig_` (criterion 7's own test asserts that prefix is absent). */
export const TRIG_PLACEHOLDER = "REPLACE-WITH-TRIG-ID";

const MCP_URL_FIELD = /"url":\s*"[^"]*"/;

/** The base URL already in a target checkout's `.mcp.json`, read the
 * same way the written file names it: `<base>/mcp/<owner>/<name>`.
 * `null` when the file is absent, unparsable, or not in that shape —
 * the caller then needs `--url` (criterion 6). */
export function baseFromExistingMcpJson(text: string | null): string | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const url = (
    parsed as { mcpServers?: { "project-orchestrator"?: { url?: unknown } } }
  )?.mcpServers?.["project-orchestrator"]?.url;
  if (typeof url !== "string") return null;
  const m = /^(.*)\/mcp\/[^/]+\/[^/]+$/.exec(url);
  return m ? m[1]! : null;
}

/** `.mcp.json`: the service's own template, with `url` substituted —
 * never re-serialized, so no field of the canonical copy can drift
 * (criterion 16, RU-012). */
export function buildMcpJson(
  templateText: string,
  base: string,
  owner: string,
  name: string,
): string {
  const url = `${base.replace(/\/+$/, "")}/mcp/${owner}/${name}`;
  if (!MCP_URL_FIELD.test(templateText)) {
    throw new Error(
      'docs/mcp-enlistment.template.json has no "url" field to substitute',
    );
  }
  return templateText.replace(MCP_URL_FIELD, `"url": "${url}"`);
}

/** `.claude/settings.json`: the SessionStart and PostToolUse hooks and
 * their timeouts, field by field as majodali/project-orchestrator's
 * own file carries them, plus the service tools' permission
 * allow-list (criterion 5; "the design", "the files written"). */
export function buildClaudeSettings(): string {
  const settings = {
    enableAllProjectMcpServers: true,
    permissions: {
      allow: [
        "mcp__project-orchestrator__watch_set",
        "mcp__project-orchestrator__watch_list",
        "mcp__project-orchestrator__watch_cancel",
        "mcp__project-orchestrator__task_next",
        "mcp__project-orchestrator__task_open",
        "mcp__project-orchestrator__task_close",
        "mcp__project-orchestrator__plan_read",
        "mcp__project-orchestrator__node_add",
        "mcp__project-orchestrator__node_update",
        "mcp__project-orchestrator__node_remove",
      ],
    },
    hooks: {
      SessionStart: [
        {
          hooks: [
            {
              type: "command",
              command:
                'node "${CLAUDE_PROJECT_DIR}/plugin/scripts/session_start.ts"',
              timeout: 300,
            },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: "mcp__project-orchestrator__task_close",
          hooks: [
            {
              type: "command",
              command:
                'node "${CLAUDE_PROJECT_DIR}/plugin/scripts/task_cost_hook.ts"',
              timeout: 40,
            },
          ],
        },
      ],
    },
  };
  return JSON.stringify(settings, null, 2) + "\n";
}

/** `orchestration/orchestrator.json`: the top-level `mergeRule`
 * (D788), the deadline (`checkAfterMinutes`) and liveness
 * (`taskLiveness`) settings, and a disabled fire section naming each
 * role's secret and a placeholder `trig` (criterion 7, criterion 8). */
export function buildOrchestratorJson(owner: string, name: string): string {
  const role = (r: "planner" | "implementer" | "reviewer") => ({
    trig: TRIG_PLACEHOLDER,
    secret: `agent/project-orchestrator/${name}/${r}`,
  });
  const settings = {
    mergeRule: "owner-approves",
    checkAfterMinutes: 45,
    taskLiveness: {
      enabled: true,
      defaultEstimateMinutes: 30,
      estimateFactor: 2,
      minQuietMinutes: 20,
      etaGraceMinutes: 10,
      minReportMinutes: 5,
    },
    fire: {
      enabled: false,
      repositories: {
        [`${owner}/${name}`]: {
          planner: role("planner"),
          implementer: role("implementer"),
          reviewer: role("reviewer"),
        },
      },
    },
  };
  return JSON.stringify(settings, null, 2) + "\n";
}

/** `docs/backlog.md`: a starter Backlog in the K-004 shape the
 * importer reads, one example row for the session to replace
 * (criterion 9). */
export function buildStarterBacklog(): string {
  return [
    "# Backlog",
    "",
    "Reader: the session onboarding this project. Replace the row below",
    "with the project's own open and completed work, one row per node,",
    "in this shape: a bolded title, an em dash, then the outcome as a",
    "sentence. `plan-state import --write` reads this file once, before",
    "`orchestration/state.json` exists; after that the state file is the",
    "progress truth and this file is the service's own rendering of it.",
    "",
    "## Upcoming",
    "",
    "- [ ] **Describe the first piece of work** — Replace this row with " +
      "the project's own next step, written as a one-sentence outcome.",
    "",
  ].join("\n");
}

/** `.github/workflows/orchestration-checks.yml`: a new workflow, never
 * an edit to one already there (criterion 13; "the design", "The
 * guard as its own workflow"). Mirrors majodali/methodology-tools'
 * own `checks.yml`, the first project onboarded this way. */
export function buildGuardWorkflow(): string {
  return [
    "name: Orchestration checks",
    "",
    "# The first check a pull request meets: it must not change the files",
    "# the orchestration service owns, and the state file must pass",
    "# `plan-state check` (majodali/project-orchestrator-service,",
    "# docs/process/how-we-work.md). Whether this is a *required* check",
    "# is the owner's branch setting, not something this file sets.",
    "",
    '"on":',
    "  pull_request:",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  checks:",
    "    name: Service-owned files, state check",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Checkout",
    "        uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0",
    "        with:",
    "          # Two commits, so the step below can compare a pull",
    "          # request's merge commit with its first parent, the base.",
    "          fetch-depth: 2",
    "      - name: Set up Node.js",
    "        uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0",
    "        with:",
    '          node-version: "22"',
    "          cache: npm",
    "      - name: Install dependencies",
    "        run: npm ci",
    "      - name: Service-owned files untouched",
    "        run: |",
    "          git diff --name-only HEAD^1 HEAD | node plugin/scripts/check_service_owned_files.ts",
    "      - name: State check",
    "        run: npx plan-state check --repo .",
    "",
  ].join("\n");
}

/** `package.json` and `.gitignore`: only when the project has no Node
 * manifest (D787), a private package pinning
 * `project-orchestrator-service`, with `check` and `render` scripts. */
export function buildPackageJson(name: string): string {
  const pkg = {
    name,
    private: true,
    scripts: {
      check:
        "node node_modules/project-orchestrator-service/dist/model/cli.js check",
      render:
        "node node_modules/project-orchestrator-service/dist/model/cli.js render --write",
    },
    devDependencies: {
      "project-orchestrator-service":
        "github:majodali/project-orchestrator-service",
    },
  };
  return JSON.stringify(pkg, null, 2) + "\n";
}

export function buildGitignore(): string {
  return "node_modules/\n";
}

/** `CLAUDE.md`'s orchestration block: the task loop, a pointer to how
 * we work, and the files only the service writes (the design, "The
 * files written"). */
export const CLAUDE_MD_BLOCK = [
  "## How work is taken here — the task loop",
  "",
  "This project's plan is `orchestration/state.json`, the state file, and",
  "it is the progress truth. The orchestration service",
  "(majodali/project-orchestrator-service, enlisted in `.mcp.json`) is its",
  "only writer. Work on a plan node goes through the service's task loop:",
  "`task_next`, `task_open`, `task_close`. The one page on it is",
  "[how we work](https://github.com/majodali/project-orchestrator/blob/main/docs/process/how-we-work.md)",
  "in majodali/project-orchestrator, which coordinates this project.",
  "",
  "- Claim with `task_open` before any write. The service refuses a",
  "  change to a node or a decision that is not under an open task.",
  "- Work on a branch and open a pull request. Never merge it: the",
  "  service merges a task's pull request when the result is accepted.",
  "- These files are the service's alone. Never edit them, by hand or in",
  "  a pull request:",
  "  - `orchestration/state.json`",
  "  - the journal, `orchestration/journal/YYYY-MM.jsonl`",
  "  - `docs/plan-register.md`, `docs/plan.md` and `docs/backlog.md`,",
  "    which are renderings of the state file",
  "- There is no git-only fallback. When the service cannot be reached,",
  "  stop and tell the person. Never edit the state file by hand.",
  "",
].join("\n");

export function buildClaudeMd(existing: string | null): string {
  if (existing === null) return `# CLAUDE.md\n\n${CLAUDE_MD_BLOCK}`;
  return `${existing.replace(/\n*$/, "\n")}\n${CLAUDE_MD_BLOCK}`;
}

/** The plan for every one of the seven files-written entries, applying
 * "nothing already there is touched" and the two named exceptions
 * (`CLAUDE.md`'s `--append-claude-md`, the Backlog's state-file
 * check) — a pure function of what already exists, never the file
 * system itself. */
export function planEnlistment(input: PlanEnlistmentInput): EnlistEntry[] {
  const entries: EnlistEntry[] = [];

  const candidate = (relPath: string, build: () => string): void => {
    const exists = input.exists(relPath);
    if (!exists) {
      entries.push({
        path: relPath,
        action: "write",
        reason: "did not exist",
        content: build(),
      });
      return;
    }
    if (input.overwrite.has(relPath)) {
      entries.push({
        path: relPath,
        action: "write",
        reason: "named in --overwrite",
        content: build(),
      });
      return;
    }
    entries.push({
      path: relPath,
      action: "keep",
      reason: "already exists",
    });
  };

  candidate(".mcp.json", () =>
    buildMcpJson(input.mcpTemplateText, input.base, input.owner, input.name),
  );
  candidate(".claude/settings.json", () => buildClaudeSettings());

  if (input.hasPackageJson) {
    for (const p of ["package.json", ".gitignore"]) {
      entries.push({
        path: p,
        action: "skip",
        reason: "the project already has a Node manifest (D787)",
      });
    }
  } else {
    candidate("package.json", () => buildPackageJson(input.name));
    candidate(".gitignore", () => buildGitignore());
  }

  candidate(".github/workflows/orchestration-checks.yml", () =>
    buildGuardWorkflow(),
  );

  if (input.existingClaudeMd === null) {
    entries.push({
      path: "CLAUDE.md",
      action: "write",
      reason: "did not exist",
      content: buildClaudeMd(null),
    });
  } else if (input.overwrite.has("CLAUDE.md")) {
    entries.push({
      path: "CLAUDE.md",
      action: "write",
      reason: "named in --overwrite",
      content: buildClaudeMd(null),
    });
  } else if (input.appendClaudeMd) {
    entries.push({
      path: "CLAUDE.md",
      action: "write",
      reason: "appended under --append-claude-md",
      content: buildClaudeMd(input.existingClaudeMd),
    });
  } else {
    entries.push({
      path: "CLAUDE.md",
      action: "keep",
      reason:
        "already exists; pass --append-claude-md to append the orchestration " +
        `block, printed below:\n\n${CLAUDE_MD_BLOCK}`,
    });
  }

  if (input.hasStateFile) {
    entries.push({
      path: "docs/backlog.md",
      action: "keep",
      reason:
        "orchestration/state.json exists; docs/backlog.md is the service's own rendering",
    });
  } else {
    candidate("docs/backlog.md", () => buildStarterBacklog());
  }

  candidate("orchestration/orchestrator.json", () =>
    buildOrchestratorJson(input.owner, input.name),
  );

  return entries;
}
