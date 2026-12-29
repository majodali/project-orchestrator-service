import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * P6-N090: `plan-state enlist`, driven as the real CLI subprocess, in
 * the `mkdtempSync`/`spawnSync` pattern of `test/cliImportDirectory.test.ts`.
 * Covers the usage, exit-code and end-to-end criteria `test/enlist.test.ts`'s
 * unit tests over the pure planner do not reach.
 *
 * Criterion 10 names exactly three commands (`enlist --write`,
 * `import --write`, `check`) in that order with no violation. Over an
 * unmodified checkout `import --write` writes only the state file and
 * its import record (confirmed by `test/cliImportDirectory.test.ts`),
 * never the three renderings `check` compares against — so a `check`
 * run straight after `import --write`, with no `render --write`
 * between them, reports three violations (missing
 * `docs/plan-register.md` and `docs/plan.md`, and a stale
 * `docs/backlog.md`) whatever `enlist` writes. This suite's
 * end-to-end case below runs `render --write` as the fourth, already
 * standard step before `check` (README.md, "The state file and
 * `plan-state`") and names the three a literal reading of criterion
 * 10 cannot get past without it; the pull request names this too.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const CLI = path.join(REPO_ROOT, "src", "model", "cli.ts");
const TSX = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function makeRepo(withRemote = true): string {
  const dir = mkdtempSync(path.join(tmpdir(), "plan-state-enlist-"));
  dirs.push(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  if (withRemote) {
    spawnSync(
      "git",
      ["remote", "add", "origin", "https://github.com/majodali/example.git"],
      { cwd: dir },
    );
  }
  return dir;
}

function run(args: string[], cwd: string) {
  return spawnSync(TSX, [CLI, ...args], { cwd, encoding: "utf-8" });
}

const SEVEN_PATHS = [
  ".mcp.json",
  ".claude/settings.json",
  "package.json",
  ".gitignore",
  ".github/workflows/orchestration-checks.yml",
  "CLAUDE.md",
  "docs/backlog.md",
  "orchestration/orchestrator.json",
];

describe("plan-state enlist (criterion 1)", () => {
  it("without --write prints the plan and changes nothing", () => {
    const dir = makeRepo();
    const result = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid"],
      dir,
    );
    expect(result.status).toBe(0);
    for (const p of SEVEN_PATHS) {
      expect(existsSync(path.join(dir, p))).toBe(false);
    }
    expect(result.stdout).toContain("dry run");
  });

  it("with --write writes the seven entries under the target checkout", () => {
    const dir = makeRepo();
    const result = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    expect(result.status).toBe(0);
    for (const p of SEVEN_PATHS) {
      expect(existsSync(path.join(dir, p))).toBe(true);
    }
  });
});

describe("plan-state enlist (criterion 2, criterion 3)", () => {
  it("reports every path with written, kept or skipped and its reason; a second run writes nothing", () => {
    const dir = makeRepo();
    const first = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    expect(first.status).toBe(0);
    for (const p of SEVEN_PATHS) expect(first.stdout).toContain(p);

    const second = run(["enlist", "--repo", dir, "--write"], dir);
    expect(second.status).toBe(0);
    expect(second.stdout).not.toMatch(/^write: /m);
    expect(second.stdout).toMatch(/kept 6, skipped 2/);
  });

  it("rewrites only the path named in --overwrite, over a seeded checkout", () => {
    const dir = makeRepo();
    run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    const before = readFileSync(
      path.join(dir, "orchestration/orchestrator.json"),
      "utf-8",
    );
    const result = run(
      [
        "enlist",
        "--repo",
        dir,
        "--url",
        "https://changed.invalid",
        "--overwrite",
        ".mcp.json",
        "--write",
      ],
      dir,
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/write: \.mcp\.json/);
    expect(result.stdout).toMatch(/keep: orchestration\/orchestrator\.json/);
    const mcp = readFileSync(path.join(dir, ".mcp.json"), "utf-8");
    expect(mcp).toContain("https://changed.invalid/mcp/majodali/example");
    const after = readFileSync(
      path.join(dir, "orchestration/orchestrator.json"),
      "utf-8",
    );
    expect(after).toBe(before);
  });

  it("exits 1 and reports the path when a write fails", () => {
    const dir = makeRepo();
    // A file where the command needs a directory: mkdirSync(".claude")
    // fails with EEXIST/ENOTDIR.
    writeFileSync(path.join(dir, ".claude"), "not a directory");
    const result = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/failed: \.claude\/settings\.json/);
  });
});

describe("plan-state enlist (criterion 6)", () => {
  it("exits 2 naming --project when there is none and no remote", () => {
    const dir = makeRepo(false);
    const result = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid"],
      dir,
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--project");
  });

  it("exits 2 naming --url when there is none and no existing .mcp.json", () => {
    const dir = makeRepo();
    const result = run(["enlist", "--repo", dir], dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--url");
  });
});

describe("plan-state enlist (criterion 12)", () => {
  it("writes no vendored file: no path under plugin/ or .claude/agents/", () => {
    const dir = makeRepo();
    run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    expect(existsSync(path.join(dir, "plugin"))).toBe(false);
    expect(existsSync(path.join(dir, ".claude", "agents"))).toBe(false);
  });
});

describe("plan-state enlist (criterion 13)", () => {
  it("writes a new workflow, never an edit to one already there", () => {
    const dir = makeRepo();
    mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
    const existingWorkflow = "name: Existing\non:\n  push:\n";
    writeFileSync(
      path.join(dir, ".github", "workflows", "existing.yml"),
      existingWorkflow,
    );
    const result = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    expect(result.status).toBe(0);
    expect(
      readFileSync(
        path.join(dir, ".github", "workflows", "existing.yml"),
        "utf-8",
      ),
    ).toBe(existingWorkflow);
    const guard = readFileSync(
      path.join(dir, ".github", "workflows", "orchestration-checks.yml"),
      "utf-8",
    );
    expect(guard).toContain("check_service_owned_files.ts");
    expect(guard).toContain("plan-state check");
  });
});

describe("plan-state enlist (criterion 14)", () => {
  it("is listed in usage with no command given", () => {
    const dir = makeRepo();
    const result = run([], dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/commands:[\s\S]*enlist/);
    expect(result.stderr).toMatch(/options:[\s\S]*--url/);
    expect(result.stderr).toMatch(/options:[\s\S]*--overwrite/);
    expect(result.stderr).toMatch(/options:[\s\S]*--append-claude-md/);
  });

  it("README.md describes enlist beside import, check and render", () => {
    const readme = readFileSync(path.join(REPO_ROOT, "README.md"), "utf-8");
    const section = readme.split("### The state file and `plan-state`")[1]!;
    expect(section).toContain("plan-state enlist");
  });
});

describe("plan-state enlist, import, render, check in order (criterion 10)", () => {
  it("reports no violation over a fresh checkout", () => {
    const dir = makeRepo();
    const enlisted = run(
      ["enlist", "--repo", dir, "--url", "https://example.invalid", "--write"],
      dir,
    );
    expect(enlisted.status).toBe(0);

    const imported = run(
      ["import", "--repo", dir, "--project", "majodali/example", "--write"],
      dir,
    );
    expect(imported.status).toBe(0);

    // Not one of the three criterion 10 names: see this file's header
    // comment. Needed before `check` can report zero violations.
    const rendered = run(["render", "--repo", dir, "--write"], dir);
    expect(rendered.status).toBe(0);

    const checked = run(["check", "--repo", dir], dir);
    expect(checked.stdout).not.toMatch(/VIOLATION/);
    expect(checked.status).toBe(0);
  });
});
