/**
 * Names the paths two commits differ on, for the mirror's divergence
 * report (node P2-N025, C4, criteria 15 and 16; this node, P2-N192):
 * once the mirror finds the branch head is not the commit it itself
 * last wrote, it reads which paths moved between the two so the
 * report can name them — never to merge or act on the diff, only to
 * describe it.
 */

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";

export interface CommitComparer {
  /** The paths GitHub's own compare lists between `base` and `head`,
   * in whatever order it answers them. Neither commit need be an
   * ancestor of the other. */
  changedPaths(
    owner: string,
    repo: string,
    base: string,
    head: string,
  ): Promise<string[]>;
}

export class GithubAppCommitComparer implements CommitComparer {
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
  }

  async changedPaths(
    owner: string,
    repo: string,
    base: string,
    head: string,
  ): Promise<string[]> {
    const token = await this.getInstallationToken();
    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/repos/${owner}/${repo}/compare/${base}...${head}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": USER_AGENT,
        },
      },
    );
    if (!res.ok) {
      throw new Error(
        `could not compare ${base.slice(0, 7)}...${head.slice(0, 7)} on ${owner}/${repo}: HTTP ${res.status}`,
      );
    }
    const body = (await res.json()) as {
      files?: Array<{ filename: string }>;
    };
    return (body.files ?? []).map((f) => f.filename);
  }
}
