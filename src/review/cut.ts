/**
 * The one cut both `patch` and `criteria` apply (P6-N009, child A1,
 * criteria 4 and 5): a byte cap, never splitting a UTF-8 character,
 * with one line naming what was dropped. `answerBytes` (the claim
 * envelope's own budget) uses the same `Buffer.byteLength` measure;
 * this is the analogous cut for a block that is bounded by its own
 * cap instead (criterion 9).
 */

/** Cuts `text` to at most `maxBytes` UTF-8 bytes, never inside a
 * multi-byte character. Returns `null` when `text` already fits. */
export function cutAtBytes(
  text: string,
  maxBytes: number,
): { text: string; droppedBytes: number } | null {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return null;
  let end = maxBytes;
  // Back off while the byte at `end` is a UTF-8 continuation byte
  // (10xxxxxx), so the cut never lands inside a character.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1;
  const kept = buf.subarray(0, end);
  return { text: kept.toString("utf8"), droppedBytes: buf.length - end };
}

/** One document (`criteria.plan` or `criteria.spec`), cut at
 * `maxBytes` with one line naming the characters dropped. */
export function cutDocument(
  text: string,
  maxBytes: number,
): { text: string; cut: string | null } {
  const cut = cutAtBytes(text, maxBytes);
  if (cut === null) return { text, cut: null };
  const marker = `[... ${cut.droppedBytes} more characters cut]`;
  return { text: `${cut.text}${marker}`, cut: marker };
}

/** One pull request's `patch`: `files`' own diffs, in that order,
 * joined, then cut at `maxBytes` with one line naming the characters
 * and the files dropped whole. */
export function cutPatch(
  files: ReadonlyArray<{ readonly filename: string; readonly patch?: string }>,
  maxBytes: number,
): { patch: string; cut: string | null } {
  const segments = files.map(
    (f) => `diff --git a/${f.filename} b/${f.filename}\n${f.patch ?? ""}\n`,
  );
  const full = segments.join("");
  const cut = cutAtBytes(full, maxBytes);
  if (cut === null) return { patch: full, cut: null };
  // A file whose segment starts at or after the cut point is dropped
  // whole; one whose segment starts before it, but runs past it, is
  // kept in part and is not counted as dropped.
  let offset = 0;
  let filesDropped = 0;
  const keptBytes = Buffer.byteLength(cut.text, "utf8");
  for (const segment of segments) {
    if (offset >= keptBytes) filesDropped += 1;
    offset += Buffer.byteLength(segment, "utf8");
  }
  const marker = `[... ${cut.droppedBytes} more characters and ${filesDropped} more files cut]`;
  return { patch: `${cut.text}${marker}`, cut: marker };
}
