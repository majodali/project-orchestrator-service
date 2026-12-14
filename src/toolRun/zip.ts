/**
 * A minimal ZIP reader for one named entry (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, criterion 13): no dependency,
 * `node:zlib`'s `inflateRawSync` for method 8 (deflate), method 0
 * (stored) taken as-is. Enough to read a GitHub Actions artifact's
 * single small file, never a general-purpose ZIP library: no ZIP64,
 * no encryption, no split archives.
 */

import { inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const EOCD_MIN_LENGTH = 22;
const MAX_COMMENT_LENGTH = 65535;

function readUInt16LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8);
}

function readUInt32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function findEndOfCentralDirectory(zip: Uint8Array): number | null {
  if (zip.length < EOCD_MIN_LENGTH) return null;
  const start = Math.max(0, zip.length - EOCD_MIN_LENGTH - MAX_COMMENT_LENGTH);
  for (
    let offset = zip.length - EOCD_MIN_LENGTH;
    offset >= start;
    offset -= 1
  ) {
    if (readUInt32LE(zip, offset) === EOCD_SIGNATURE) return offset;
  }
  return null;
}

export type ZipEntryResult =
  | {
      readonly kind: "ok";
      readonly method: number;
      readonly data: Uint8Array;
      readonly uncompressedSize: number;
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "unparseable"; readonly reason: string };

/** The named entry's compressed bytes, method and declared
 * uncompressed size, read from the ZIP's central directory and local
 * header: `not-found` when no entry of that name is in the central
 * directory; `unparseable` when the ZIP's own structure (the
 * end-of-central-directory record, the central directory, a header,
 * or the entry's data) is truncated or malformed, naming what was
 * expected. Never decompresses: see `inflateZipEntry`. */
export function readZipEntry(
  zip: Uint8Array,
  entryName: string,
): ZipEntryResult {
  const eocdOffset = findEndOfCentralDirectory(zip);
  if (eocdOffset === null) {
    return {
      kind: "unparseable",
      reason: "no end-of-central-directory record was found",
    };
  }
  const totalEntries = readUInt16LE(zip, eocdOffset + 10);
  const centralDirSize = readUInt32LE(zip, eocdOffset + 12);
  const centralDirOffset = readUInt32LE(zip, eocdOffset + 16);
  if (centralDirOffset + centralDirSize > zip.length) {
    return {
      kind: "unparseable",
      reason: "the central directory is truncated",
    };
  }
  let offset = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (offset + 46 > zip.length) {
      return {
        kind: "unparseable",
        reason: "a central directory entry is truncated",
      };
    }
    if (readUInt32LE(zip, offset) !== CENTRAL_DIR_SIGNATURE) {
      return {
        kind: "unparseable",
        reason: "a central directory entry has the wrong signature",
      };
    }
    const method = readUInt16LE(zip, offset + 10);
    const compressedSize = readUInt32LE(zip, offset + 20);
    const uncompressedSize = readUInt32LE(zip, offset + 24);
    const nameLength = readUInt16LE(zip, offset + 28);
    const extraLength = readUInt16LE(zip, offset + 30);
    const commentLength = readUInt16LE(zip, offset + 32);
    const localHeaderOffset = readUInt32LE(zip, offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > zip.length) {
      return {
        kind: "unparseable",
        reason: "a central directory entry's name is truncated",
      };
    }
    const name = Buffer.from(zip.subarray(nameStart, nameEnd)).toString("utf8");
    const nextOffset = nameEnd + extraLength + commentLength;
    if (name === entryName) {
      if (localHeaderOffset + 30 > zip.length) {
        return {
          kind: "unparseable",
          reason: "the local file header is truncated",
        };
      }
      if (readUInt32LE(zip, localHeaderOffset) !== LOCAL_FILE_SIGNATURE) {
        return {
          kind: "unparseable",
          reason: "the local file header has the wrong signature",
        };
      }
      const localNameLength = readUInt16LE(zip, localHeaderOffset + 26);
      const localExtraLength = readUInt16LE(zip, localHeaderOffset + 28);
      const dataStart =
        localHeaderOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > zip.length) {
        return { kind: "unparseable", reason: "the entry's data is truncated" };
      }
      return {
        kind: "ok",
        method,
        data: zip.subarray(dataStart, dataEnd),
        uncompressedSize,
      };
    }
    offset = nextOffset;
  }
  return { kind: "not-found" };
}

export type InflateResult =
  | { readonly kind: "ok"; readonly data: Uint8Array }
  | { readonly kind: "unsupported-method" }
  | { readonly kind: "over-bound" }
  | { readonly kind: "error"; readonly reason: string };

/** The entry's data, stored as-is (method 0) or inflated (method 8),
 * bounded at `maxInflatedBytes`: `over-bound` when the central
 * directory's own declared size already exceeds it, so a bomb is
 * refused before any inflation is attempted; `maxOutputLength` is
 * still passed to `inflateRawSync` as a second defence. */
export function inflateZipEntry(
  entry: {
    readonly method: number;
    readonly data: Uint8Array;
    readonly uncompressedSize: number;
  },
  maxInflatedBytes: number,
): InflateResult {
  if (entry.method !== 0 && entry.method !== 8) {
    return { kind: "unsupported-method" };
  }
  if (entry.uncompressedSize > maxInflatedBytes) {
    return { kind: "over-bound" };
  }
  if (entry.method === 0) {
    if (entry.data.length > maxInflatedBytes) return { kind: "over-bound" };
    return { kind: "ok", data: entry.data };
  }
  try {
    const data = inflateRawSync(Buffer.from(entry.data), {
      maxOutputLength: maxInflatedBytes,
    });
    return { kind: "ok", data: new Uint8Array(data) };
  } catch (err) {
    return {
      kind: "error",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
