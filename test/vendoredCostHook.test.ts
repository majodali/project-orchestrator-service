/**
 * Drift check for this repository's vendored copy of the cost hook
 * (RU-012: one canonical copy — majodali/project-orchestrator's
 * plugin/scripts/task_cost_hook.ts and plugin/scripts/lib/task-cost.ts
 * — vendored outward by a generator with a `--check` drift mode; the
 * consumer never edits its copy). majodali/project-orchestrator owns
 * vendor_cost_hook.ts itself, so it is not vendored here and this
 * check cannot run it directly; instead it fetches the source file at
 * the commit plugin/scripts/vendored-source.json names from
 * raw.githubusercontent.com — a public, anonymous read of a public
 * repository, no credential needed (verified: a request with every
 * ambient credential stripped still returns the file) — and
 * reproduces vendor_cost_hook.ts's own header format to compute what
 * the vendored copy should read.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

interface VendoredSource {
  repository: string;
  commit: string;
  files: string[];
}

const repoRoot = path.join(import.meta.dirname, "..");
const manifest: VendoredSource = JSON.parse(
  readFileSync(
    path.join(repoRoot, "plugin", "scripts", "vendored-source.json"),
    "utf-8",
  ),
);

// Mirrors majodali/project-orchestrator's plugin/scripts/vendor_cost_hook.ts
// header()/withHeader() (RU-012): the banner it inserts after a shebang
// line, when there is one, otherwise prepended.
function withHeader(text: string, sourcePath: string): string {
  const h =
    `// Generated from ${sourcePath} in ${manifest.repository}` +
    " by vendor_cost_hook.ts (RU-012) - do not edit here; edit the" +
    " source and re-run.\n";
  if (text.startsWith("#!")) {
    const nl = text.indexOf("\n");
    if (nl !== -1) return text.slice(0, nl + 1) + h + text.slice(nl + 1);
  }
  return h + text;
}

describe("vendored cost hook (RU-012)", () => {
  for (const rel of manifest.files) {
    it(`${rel} matches ${manifest.repository} at ${manifest.commit}`, async () => {
      const url = `https://raw.githubusercontent.com/${manifest.repository}/${manifest.commit}/${rel}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        throw new Error(`could not fetch ${url}: HTTP ${res.status}`);
      }
      const expected = withHeader(await res.text(), rel);
      const actual = readFileSync(path.join(repoRoot, rel), "utf-8");
      expect(actual).toBe(expected);
    }, 20_000);
  }
});
