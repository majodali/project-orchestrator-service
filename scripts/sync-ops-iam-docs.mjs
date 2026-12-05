// Keeps every embedded copy of an `ops/iam/` document, in the pages
// that carry one, byte-equal to its file — the generator RU-012 asks
// for: `ops/iam/*.json` is the one canonical copy, this script vendors
// it outward, and no page is hand-edited to match it.
//
// Run with no flag to rewrite every page's embedded blocks from the
// files on disk (after changing a file under `ops/iam/`, before
// committing). Run with `--check` to fail instead of writing — the
// drift check `.github/workflows/checks.yml` runs on every pull
// request (P2-N223, C1a, criterion 2).
//
// Each block sits between `<!-- ops/iam/<file> begin -->` and
// `<!-- ops/iam/<file> end -->` in the page `ops/iam/manifest.json`
// names for it (docs/specs/p2-n223-iam-in-source-control.md, "The
// embedding"). This script never adds those markers to a page that
// does not already carry them for a document — it only fills in what
// already sits between a pair that exists.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");

const manifest = JSON.parse(
  readFileSync(path.join(root, "ops", "iam", "manifest.json"), "utf8"),
);

function expectedBlock(file) {
  const raw = readFileSync(path.join(root, "ops", "iam", file), "utf8");
  const trimmed = raw.replace(/\n+$/, "");
  return (
    `<!-- ops/iam/${file} begin -->\n\n` +
    "```json\n" +
    trimmed +
    "\n```\n\n" +
    `<!-- ops/iam/${file} end -->`
  );
}

function markerRange(pageText, file) {
  const begin = `<!-- ops/iam/${file} begin -->`;
  const end = `<!-- ops/iam/${file} end -->`;
  const beginAt = pageText.indexOf(begin);
  const endAt = pageText.indexOf(end);
  if (beginAt === -1 || endAt === -1 || endAt < beginAt) {
    return null;
  }
  return { start: beginAt, stop: endAt + end.length };
}

const byPage = new Map();
for (const doc of manifest.documents) {
  if (!byPage.has(doc.page)) byPage.set(doc.page, []);
  byPage.get(doc.page).push(doc);
}

let drift = false;
for (const [page, docs] of byPage) {
  const pagePath = path.join(root, page);
  let text = readFileSync(pagePath, "utf8");
  let changed = false;
  for (const doc of docs) {
    const range = markerRange(text, doc.file);
    if (!range) {
      console.error(
        `sync-ops-iam-docs: ${page} carries no "<!-- ops/iam/${doc.file} begin -->" / "end" marker pair — add it once by hand before this script can keep it in sync.`,
      );
      process.exitCode = 1;
      continue;
    }
    const current = text.slice(range.start, range.stop);
    const expected = expectedBlock(doc.file);
    if (current !== expected) {
      if (check) {
        console.error(
          `sync-ops-iam-docs --check: drift between ${page} (between its "ops/iam/${doc.file}" markers) and ops/iam/${doc.file}.`,
        );
        drift = true;
      } else {
        text = text.slice(0, range.start) + expected + text.slice(range.stop);
        changed = true;
      }
    }
  }
  if (!check && changed) {
    writeFileSync(pagePath, text);
    console.log(`sync-ops-iam-docs: rewrote the embedded blocks in ${page}.`);
  }
}

if (check && drift) {
  console.error(
    "sync-ops-iam-docs --check: drift found. Run `node scripts/sync-ops-iam-docs.mjs` and commit the result.",
  );
  process.exit(1);
}
if (check && !drift && process.exitCode !== 1) {
  console.log(
    "sync-ops-iam-docs --check: every embedded block matches its file.",
  );
}
