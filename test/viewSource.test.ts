import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * What the view's source may reach (node P2-N021, task E1; criteria V6
 * and V17 of the specification of P2-N003, child 1). Walks every
 * relative import from `src/view/`, transitively, and checks that no
 * module reached is the lease backend, a write tool or an AWS SDK
 * client, and that no module reached imports one — except the version
 * marker's own two packages (node P2-N025, C3; ask A7, ratified
 * D263), the one AWS SDK client this node's own plan calls for. The
 * rest of the invariant is unchanged — no DynamoDB, no lease table, no
 * write tool: the view still writes only through `StateStore` (V17).
 *
 * Node P2-N219 made the view's own writes take a held-state version
 * under `HELD_STATE=mirror`, the same way a tool write does, without
 * widening what this test allows: `StateStore` already accepted a
 * `held` writer (node P2-N190); src/view/routes.ts now accepts one too
 * (`ViewOptions.held`), as the plain `HeldStateWriter` interface
 * (src/heldState/heldStateStore.ts, which itself imports nothing), so
 * it is reached here and its own file holds no forbidden import. The
 * held state's own DynamoDB table and SQS queue (C4) are still out of
 * reach from here: `getDefaultHeldStateWriter` (src/heldState/default.ts),
 * which reaches both, is called only from src/httpApp.ts — outside
 * this test's closure — and the instance it builds is handed to the
 * view from there, never built inside src/view/ itself.
 */

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const VIEW_DIR = path.join(REPO_ROOT, "src", "view");

const FORBIDDEN_MODULE =
  /(leaseBackend|LeaseBackend|aliasLeaseTable|dynamo|planWriteTools|updateEngine|transitions|mcpServer)\.ts$/;
const FORBIDDEN_PACKAGE = /^@aws-sdk\//;
/** The version marker's own packages (node P2-N025, C3): the one
 * exception to `FORBIDDEN_PACKAGE`. */
const ALLOWED_AWS_PACKAGES = new Set([
  "@aws-sdk/client-s3",
  "@aws-sdk/s3-request-presigner",
]);

function importsOf(file: string): string[] {
  const source = readFileSync(file, "utf-8");
  return [
    ...source.matchAll(
      /^\s*(?:import|export)[^"';]*?from\s+["']([^"']+)["']/gm,
    ),
  ].map((m) => m[1]!);
}

function closure(): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const queue = readdirSync(VIEW_DIR)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => path.join(VIEW_DIR, name));
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    const specifiers = importsOf(file);
    seen.set(file, specifiers);
    for (const spec of specifiers) {
      if (spec.startsWith(".")) {
        queue.push(
          path.resolve(path.dirname(file), spec.replace(/\.js$/, ".ts")),
        );
      }
    }
  }
  return seen;
}

describe("V6 and V17 — the view reaches no store but git and the version marker", () => {
  it("imports, directly or transitively, no lease backend, write tool or AWS SDK client beyond the version marker's own", () => {
    const reached = closure();
    expect(reached.size).toBeGreaterThan(5);
    for (const [file, specifiers] of reached) {
      const relative = path.relative(REPO_ROOT, file);
      expect(relative, relative).not.toMatch(FORBIDDEN_MODULE);
      for (const spec of specifiers) {
        if (ALLOWED_AWS_PACKAGES.has(spec)) continue;
        expect(spec, `${relative} imports ${spec}`).not.toMatch(
          FORBIDDEN_PACKAGE,
        );
      }
    }
  });
});
