/**
 * Reruns a run's failed jobs through the installed App (P2-N223, C2):
 * `POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs`,
 * with the `Actions: Read and write` permission `GithubAppPreviewDispatch`
 * (./previewDispatch.ts) already uses — no new App permission is
 * requested (the specification of p2-n223-aws-operations.md,
 * criterion 11).
 */

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";

export interface RerunFailedRun {
  rerun(
    owner: string,
    repo: string,
    runId: string,
  ): Promise<{ status: number }>;
}

export class RerunFailedRunError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "RerunFailedRunError";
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

export class GithubAppRerunFailedRun implements RerunFailedRun {
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
  }

  async rerun(
    owner: string,
    repo: string,
    runId: string,
  ): Promise<{ status: number }> {
    const token = await this.getInstallationToken();
    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${owner}/${repo}/actions/runs/${encodeURIComponent(runId)}/rerun-failed-jobs`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": USER_AGENT,
        },
      },
    );
    if (!res.ok) {
      const hint =
        res.status === 403 || res.status === 404
          ? "; the GitHub App needs `Actions: Read and write` and to be installed on that repository"
          : "";
      throw new RerunFailedRunError(
        `could not rerun failed jobs of run ${runId} on ${owner}/${repo}${hint}`,
        res.status,
        await safeText(res),
      );
    }
    return { status: res.status };
  }
}
