/**
 * A minimal single-entry ZIP builder for tests of
 * src/toolRun/zip.ts and src/toolRun/report.ts: no library, just the
 * handful of fields those readers themselves parse.
 */

import { deflateRawSync } from "node:zlib";

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return b;
}

/** A well-formed ZIP holding exactly one entry, stored (`method: 0`)
 * or deflated (`method: 8`). */
export function buildZip(
  entryName: string,
  content: Buffer,
  method: 0 | 8 = 0,
): Uint8Array {
  const nameBuf = Buffer.from(entryName, "utf8");
  const data = method === 8 ? deflateRawSync(content) : content;
  const localHeader = Buffer.concat([
    u32(0x04034b50),
    u16(20),
    u16(0),
    u16(method),
    u16(0),
    u16(0),
    u32(0),
    u32(data.length),
    u32(content.length),
    u16(nameBuf.length),
    u16(0),
    nameBuf,
  ]);
  const centralHeader = Buffer.concat([
    u32(0x02014b50),
    u16(20),
    u16(20),
    u16(0),
    u16(method),
    u16(0),
    u16(0),
    u32(0),
    u32(data.length),
    u32(content.length),
    u16(nameBuf.length),
    u16(0),
    u16(0),
    u16(0),
    u16(0),
    u32(0),
    u32(0),
    nameBuf,
  ]);
  const centralDirOffset = localHeader.length + data.length;
  const eocd = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(1),
    u16(1),
    u32(centralHeader.length),
    u32(centralDirOffset),
    u16(0),
  ]);
  return new Uint8Array(
    Buffer.concat([localHeader, data, centralHeader, eocd]),
  );
}

/** An empty ZIP: a central directory of zero entries, still a valid
 * end-of-central-directory record — exercises "no such entry" without
 * also exercising "unparseable". */
export function buildEmptyZip(): Uint8Array {
  const eocd = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(0),
    u16(0),
    u32(0),
    u32(0),
    u16(0),
  ]);
  return new Uint8Array(eocd);
}
