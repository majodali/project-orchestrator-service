/**
 * Which projects `project_reset` may overwrite (P2-N196, specification
 * §4): deployment configuration, not state — read from an environment
 * variable, never git — and no code here names a repository (D067):
 * everything repository-shaped comes from `RESETTABLE_PROJECTS` itself.
 *
 * `RESETTABLE_PROJECTS` is a comma-separated list of `owner/repo`, each
 * item trimmed. Absent or empty means no project is resettable — the
 * production default (template.yaml's `ResettableProjects` parameter),
 * so `project_reset` ships in the production function (D474) but
 * refuses every call there until this is set. A malformed or duplicate
 * item is refused, naming what was required and what was found
 * (RU-013).
 */

const REPO_ID = /^[\w.-]+\/[\w.-]+$/;

export type ResettableProjectsResult =
  { ok: true; projects: string[] } | { ok: false; missing: string[] };

export function loadResettableProjects(
  env: NodeJS.ProcessEnv = process.env,
): ResettableProjectsResult {
  const raw = env.RESETTABLE_PROJECTS?.trim();
  if (!raw) return { ok: true, projects: [] };

  const items = raw.split(",").map((s) => s.trim());
  const seen = new Set<string>();
  const projects: string[] = [];
  for (const item of items) {
    if (item === "" || !REPO_ID.test(item)) {
      return {
        ok: false,
        missing: [
          `RESETTABLE_PROJECTS (item ${JSON.stringify(item)} is not "<owner>/<repo>")`,
        ],
      };
    }
    if (seen.has(item)) {
      return {
        ok: false,
        missing: [`RESETTABLE_PROJECTS (duplicate project ${item})`],
      };
    }
    seen.add(item);
    projects.push(item);
  }
  return { ok: true, projects };
}

/** Whether `owner`/`repo` is on the resettable list. */
export function isResettableProject(
  projects: readonly string[],
  owner: string,
  repo: string,
): boolean {
  return projects.includes(`${owner}/${repo}`);
}
