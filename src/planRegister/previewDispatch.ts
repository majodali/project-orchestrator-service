/**
 * Dispatches a repository's preview-deploy workflow through the
 * installed App (P2-N074): `workflow_dispatch`, against the workflow
 * file a `PREVIEW_DEPLOYS` item names, with the pull request's number
 * as its one input (`.github/workflows/preview.yml`'s own input,
 * `pull_request_number`). GitHub's dispatch endpoint answers no run
 * identifier (criterion 2); this never polls for one.
 *
 * The App needs `Actions: Read and write` on the repository it
 * dispatches in, named in docs/runbook.md together with
 * `PREVIEW_DEPLOYS` (D152, criterion 8).
 */

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";

export interface PreviewDispatch {
  dispatch(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    pullRequestNumber: number;
  }): Promise<void>;
}

export class PreviewDispatchError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "PreviewDispatchError";
    this.status = status;
    this.body = body;
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

export class GithubAppPreviewDispatch implements PreviewDispatch {
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const token = await this.getInstallationToken();
    return this.fetchImpl(`${GITHUB_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async fail(what: string, res: Response): Promise<never> {
    const hint =
      res.status === 403 || res.status === 404
        ? "; the GitHub App needs `Actions: Read and write` and to be installed on that repository"
        : "";
    throw new PreviewDispatchError(
      `${what}${hint}`,
      res.status,
      await safeText(res),
    );
  }

  async dispatch(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    pullRequestNumber: number;
  }): Promise<void> {
    const repoRes = await this.call(
      "GET",
      `/repos/${input.owner}/${input.repo}`,
    );
    if (!repoRes.ok) {
      return this.fail(`could not read ${input.owner}/${input.repo}`, repoRes);
    }
    const base = ((await repoRes.json()) as { default_branch: string })
      .default_branch;
    const res = await this.call(
      "POST",
      `/repos/${input.owner}/${input.repo}/actions/workflows/${encodeURIComponent(input.workflowFile)}/dispatches`,
      {
        ref: base,
        inputs: { pull_request_number: String(input.pullRequestNumber) },
      },
    );
    if (!res.ok) {
      return this.fail(
        `could not dispatch ${input.workflowFile} on ${input.owner}/${input.repo}`,
        res,
      );
    }
  }
}
