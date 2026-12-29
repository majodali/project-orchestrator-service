#!/usr/bin/env node
/**
 * `plan-state`: the state file's command line.
 *
 *   plan-state import --repo <path> [--overrides <file>] [--accepted <plan>=<date>]... [--write]
 *   plan-state check  --repo <path>
 *   plan-state render --repo <path> [--write]
 *   plan-state enlist --repo <path> [--project <owner>/<name>] [--url <base>]
 *                      [--overwrite <path>]... [--append-claude-md] [--write]
 *
 * Exit 0 when clean, 1 on a violation or a failure, 2 on usage.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  BACKLOG_PATH,
  PLAN_PATH,
  REGISTER_PATH,
  STATE_PATH,
  checkRepository,
  checkState,
  formatFinding,
  type Finding,
} from "./check.js";
import {
  baseFromExistingMcpJson,
  planEnlistment,
  type EnlistEntry,
} from "./enlist.js";
import {
  importState,
  renderImportRecord,
  type Overrides,
} from "./importState.js";
import { orderSiblingsByDependency } from "./order.js";
import { renderBacklog, renderPlan, renderRegister } from "./render.js";
import { formatState } from "./schema.js";

const RECORD_PATH = "orchestration/import-record.md";

function usage(): never {
  console.error(
    [
      "usage: plan-state <command> --repo <path> [options]",
      "",
      "commands:",
      "  import   read the frozen registers and write the state file and its import record (--write)",
      "  check    validate the state file and its renderings in the repository",
      "  render   write docs/plan-register.md, docs/plan.md and docs/backlog.md from the state file (--write)",
      "  enlist   write an incoming repository's enlistment files and a starter Backlog (--write)",
      "",
      "options:",
      "  --repo <path>            the managed repository (default: cwd)",
      "  --project <owner/name>   import, enlist: the project name (default: from the git remote)",
      "  --overrides <file>       import: hand corrections, applied last",
      "  --accepted <plan>=<date> import: a plan whose decisions the owner accepted together",
      "  --url <base>             enlist: the service's base URL (default: the target's own .mcp.json)",
      "  --overwrite <path>       enlist: a path to rewrite even though it already exists, repeatable",
      "  --append-claude-md       enlist: append the orchestration block to an existing CLAUDE.md",
      "  --write                  import, render, enlist: write the files instead of printing",
    ].join("\n"),
  );
  process.exit(2);
}

function readOptional(root: string, rel: string): string | null {
  const p = path.join(root, rel);
  return existsSync(p) ? readFileSync(p, "utf-8") : null;
}

function writeOutput(root: string, rel: string, content: string): void {
  const p = path.join(root, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
}

function projectFromRemote(root: string): string | null {
  const config = readOptional(root, ".git/config");
  const m = config
    ? /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/m.exec(config)
    : null;
  return m ? m[1]! : null;
}

/** This package's own root: two directories up from this module,
 * `dist/model/cli.js` once built or `src/model/cli.ts` run directly,
 * either way the directory that holds `docs/`. Installed as a git
 * dependency, this is the installed package's own root — never a
 * literal host or path baked in (criterion 6). */
function packageRoot(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function runEnlist(
  root: string,
  entries: EnlistEntry[],
  write: boolean,
): number {
  if (write) {
    for (const entry of entries) {
      if (entry.action !== "write") continue;
      try {
        writeOutput(root, entry.path, entry.content!);
      } catch (err) {
        entry.action = "failed";
        entry.reason = `could not write: ${err instanceof Error ? err.message : String(err)}`;
        entry.content = undefined;
      }
    }
  }
  for (const entry of entries) {
    const verb = write
      ? entry.action
      : entry.action === "write"
        ? "would write"
        : entry.action;
    console.log(`${verb}: ${entry.path} — ${entry.reason}`);
  }
  const failed = entries.filter((e) => e.action === "failed");
  if (!write) {
    console.log(
      "plan-state: dry run; nothing written. Pass --write to write these files.",
    );
  } else {
    console.log(
      `plan-state: enlist wrote ${entries.filter((e) => e.action === "write").length}, kept ${entries.filter((e) => e.action === "keep").length}, skipped ${entries.filter((e) => e.action === "skip").length}, failed ${failed.length}.`,
    );
  }
  return failed.length > 0 ? 1 : 0;
}

function report(findings: Finding[]): number {
  for (const f of findings) console.log(formatFinding(f));
  const violations = findings.filter((f) => f.severity === "violation").length;
  const warnings = findings.length - violations;
  console.log(
    `plan-state: ${violations} violation(s), ${warnings} warning(s).`,
  );
  return violations > 0 ? 1 : 0;
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      project: { type: "string" },
      overrides: { type: "string" },
      accepted: { type: "string", multiple: true },
      write: { type: "boolean" },
      url: { type: "string" },
      overwrite: { type: "string", multiple: true },
      "append-claude-md": { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (!command) usage();
  const root = path.resolve(values.repo ?? process.cwd());

  if (command === "enlist") {
    const project = values.project ?? projectFromRemote(root);
    if (!project) {
      console.error("plan-state: --project is needed; no GitHub remote found");
      return 2;
    }
    const [owner, name] = project.split("/");
    if (!owner || !name) {
      console.error(
        `plan-state: --project must be <owner>/<name>, got ${project}`,
      );
      return 2;
    }
    const existingMcp = readOptional(root, ".mcp.json");
    const base = values.url ?? baseFromExistingMcpJson(existingMcp);
    if (!base) {
      console.error(
        "plan-state: --url is needed; no .mcp.json was found to read it from",
      );
      return 2;
    }
    const templatePath = path.join(
      packageRoot(),
      "docs",
      "mcp-enlistment.template.json",
    );
    let mcpTemplateText: string;
    try {
      mcpTemplateText = readFileSync(templatePath, "utf-8");
    } catch (err) {
      console.error(
        `plan-state: could not read ${templatePath}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 1;
    }
    const entries = planEnlistment({
      project,
      owner,
      name,
      base,
      hasStateFile: existsSync(path.join(root, STATE_PATH)),
      hasPackageJson: existsSync(path.join(root, "package.json")),
      existingClaudeMd: readOptional(root, "CLAUDE.md"),
      mcpTemplateText,
      overwrite: new Set(values.overwrite ?? []),
      appendClaudeMd: values["append-claude-md"] === true,
      exists: (rel) => existsSync(path.join(root, rel)),
    });
    return runEnlist(root, entries, values.write === true);
  }

  if (command === "import") {
    const register = readOptional(root, REGISTER_PATH);
    const backlog = register === null ? readOptional(root, BACKLOG_PATH) : null;
    if (register === null && backlog === null) {
      console.error(
        `plan-state: neither ${REGISTER_PATH} nor ${BACKLOG_PATH} found under ${root}`,
      );
      return 1;
    }
    const project = values.project ?? projectFromRemote(root);
    if (!project) {
      console.error("plan-state: --project is needed; no GitHub remote found");
      return 1;
    }
    const plans = new Map<string, string>();
    const plansDir = path.join(root, "docs", "plans");
    if (existsSync(plansDir)) {
      for (const f of readdirSync(plansDir).sort()) {
        if (f.endsWith(".md"))
          plans.set(
            `docs/plans/${f}`,
            readFileSync(path.join(plansDir, f), "utf-8"),
          );
      }
    }
    const acceptedPlans: Record<string, string> = {};
    for (const a of values.accepted ?? []) {
      const [p, d] = a.split("=");
      if (!p || !d) usage();
      acceptedPlans[p] = d;
    }
    const overrides = values.overrides
      ? (JSON.parse(
          readFileSync(path.resolve(values.overrides), "utf-8"),
        ) as Overrides)
      : null;
    const { state: imported, record } = importState({
      project,
      register,
      backlog,
      costLog: readOptional(root, "docs/cost-log.md"),
      journal: readOptional(root, "orchestration/journal.jsonl"),
      rulings: readOptional(root, "docs/rulings.md"),
      plans,
      acceptedPlans,
      exists: (rel) => existsSync(path.join(root, rel)),
      overrides,
    });
    const state = { ...imported, nodes: orderSiblingsByDependency(imported) };
    const today = new Date().toISOString().slice(0, 10);
    const recordText = renderImportRecord(record, today);
    if (values.write) {
      writeOutput(root, STATE_PATH, formatState(state));
      writeOutput(root, RECORD_PATH, recordText);
      console.log(`plan-state: wrote ${STATE_PATH} and ${RECORD_PATH}`);
    } else {
      console.log(recordText);
    }
    const { findings } = checkState(state);
    return report(findings);
  }

  const stateText = readOptional(root, STATE_PATH);
  if (stateText === null) {
    console.error(`plan-state: ${STATE_PATH} not found under ${root}`);
    return 1;
  }
  let value: unknown;
  try {
    value = JSON.parse(stateText);
  } catch (err) {
    console.error(
      `plan-state: ${STATE_PATH} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }
  const { state, findings } = checkState(value);
  if (state === null) return report(findings);

  if (command === "check") {
    if (formatState(state) !== stateText) {
      findings.push({
        severity: "warning",
        invariant: 1,
        subject: null,
        message: `${STATE_PATH} is not in the canonical format; rewrite it with plan-state render --write`,
      });
    }
    findings.push(
      ...checkRepository(state, root, (rel) => readOptional(root, rel)),
    );
    return report(findings);
  }

  if (command === "render") {
    const ordered = { ...state, nodes: orderSiblingsByDependency(state) };
    const register = renderRegister(ordered);
    const plan = renderPlan(ordered);
    const backlog = renderBacklog(ordered);
    if (values.write) {
      writeOutput(root, STATE_PATH, formatState(ordered));
      writeOutput(root, REGISTER_PATH, register);
      writeOutput(root, PLAN_PATH, plan);
      writeOutput(root, BACKLOG_PATH, backlog);
      console.log(
        `plan-state: wrote ${REGISTER_PATH}, ${PLAN_PATH} and ${BACKLOG_PATH}`,
      );
    } else {
      console.log(register);
      console.log(plan);
      console.log(backlog);
    }
    return report(findings);
  }

  usage();
}

process.exit(main(process.argv.slice(2)));
