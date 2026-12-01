/**
 * The service's own preview-dispatch configuration (P2-N074, criterion
 * 4): which repositories' pull requests a `verify` claim starts a
 * preview run for. Deployment configuration, not state — so this
 * reads an environment variable, never git — and no code here names a
 * repository or a project (D067): everything repository-shaped comes
 * from `PREVIEW_DEPLOYS` itself.
 *
 * `PREVIEW_DEPLOYS` is a comma-separated list of
 * `<owner>/<repo>|<workflow file>|<endpoint>`, each item trimmed. An
 * absent or empty value is not an error — it means no repository has
 * a preview configured, so a `verify` claim answers exactly as it did
 * before this node (criterion 6). A malformed or duplicate item is
 * refused by naming what was required and what was found (RU-013).
 */

export interface PreviewDeploy {
  readonly owner: string;
  readonly repo: string;
  readonly workflowFile: string;
  readonly endpoint: string;
}

export type PreviewDeployListResult =
  { ok: true; deploys: PreviewDeploy[] } | { ok: false; missing: string[] };

const REPO_ID = /^[\w.-]+\/[\w.-]+$/;
const ITEM_SHAPE = '"<owner>/<repo>|<workflow file>|<endpoint>"';

export function loadPreviewDeploys(
  env: NodeJS.ProcessEnv = process.env,
): PreviewDeployListResult {
  const raw = env.PREVIEW_DEPLOYS?.trim();
  if (!raw) return { ok: true, deploys: [] };

  const items = raw.split(",").map((s) => s.trim());
  const seen = new Set<string>();
  const deploys: PreviewDeploy[] = [];
  for (const item of items) {
    if (item === "") {
      return {
        ok: false,
        missing: [
          `PREVIEW_DEPLOYS (got ${JSON.stringify(raw)}; expected a comma-separated list of ${ITEM_SHAPE})`,
        ],
      };
    }
    const parts = item.split("|").map((s) => s.trim());
    const [repoId, workflowFile, endpoint] = parts;
    if (
      parts.length !== 3 ||
      !repoId ||
      !REPO_ID.test(repoId) ||
      !workflowFile ||
      !endpoint
    ) {
      return {
        ok: false,
        missing: [
          `PREVIEW_DEPLOYS (item ${JSON.stringify(item)} is not ${ITEM_SHAPE})`,
        ],
      };
    }
    const [owner, repo] = repoId.split("/") as [string, string];
    const key = `${owner}/${repo}`;
    if (seen.has(key)) {
      return {
        ok: false,
        missing: [`PREVIEW_DEPLOYS (duplicate repository ${key})`],
      };
    }
    seen.add(key);
    deploys.push({ owner, repo, workflowFile, endpoint });
  }
  return { ok: true, deploys };
}

/** The preview deploy a `owner`/`repo` pair resolves to, or undefined
 * when that repository has no preview configured. */
export function findPreviewDeploy(
  deploys: readonly PreviewDeploy[],
  owner: string,
  repo: string,
): PreviewDeploy | undefined {
  return deploys.find((d) => d.owner === owner && d.repo === repo);
}
