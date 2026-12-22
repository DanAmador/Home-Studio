import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { crc32 } from "node:zlib";

/**
 * A zip of files, streamed: stored, not deflated (renders are mp4s and jpegs already), so nothing is held in memory and nothing is
 * staged on disk. Always zip64 (a run's renders are 2 GB, all of them more than 4): the sizes are 8 bytes and the directory ends with
 * the zip64 records.
 * ponytail: no dependency and no `zip` on PATH, so no deflate, no encryption and no symlinks; a reader older than zip64 (2001) can't
 * open it. Each file is read twice, its CRC first, because a stored file with its CRC after it (a data descriptor) is one a reader
 * going front to back (macOS's ditto, Archive Utility) can't find the end of; a file that changes between the reads makes a bad entry.
 */
export interface ZipEntry {
  /** The name inside the zip; `/` makes a folder. */
  name: string;
  /** The file on disk. */
  file: string;
}

const u16 = (n: number) => Buffer.from([n & 255, (n >> 8) & 255]);
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const u32 = (n: number) => Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
const dosOf = (d: Date) => ({ time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });
const MAX32 = u32(0xffffffff);
/** The extra field zip64 asks for: id 1, then its fields. */
const zip64 = (...fields: Buffer[]) => Buffer.concat([u16(1), u16(fields.length * 8), ...fields]);
/** Flag bit 11: names are UTF-8. */
const FLAGS = 0x0800;

export async function* zipOf(entries: readonly ZipEntry[]): AsyncGenerator<Buffer> {
  const central: Buffer[] = [];
  let offset = 0;
  const put = (...parts: Buffer[]): Buffer => {
    const out = Buffer.concat(parts);
    offset += out.length;
    return out;
  };
  for (const { name, file } of entries) {
    const label = Buffer.from(name);
    const info = await stat(file);
    const { time, date } = dosOf(info.mtime);
    const size = info.size;
    let crc = 0;
    for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) crc = crc32(chunk, crc);
    const at = offset;
    yield put(u32(0x04034b50), u16(45), u16(FLAGS), u16(0), u16(time), u16(date), u32(crc), MAX32, MAX32, u16(label.length), u16(20), label, zip64(u64(size), u64(size)));
    for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) yield put(chunk);
    central.push(Buffer.concat([u32(0x02014b50), u16(45), u16(45), u16(FLAGS), u16(0), u16(time), u16(date), u32(crc), MAX32, MAX32, u16(label.length), u16(28), u16(0), u16(0), u16(0), u32(0), MAX32, label, zip64(u64(size), u64(size), u64(at))]));
  }
  const directory = Buffer.concat(central);
  const start = offset;
  const n = central.length;
  // The directory, the zip64 end record and its locator, then the plain end record, which says "look there".
  yield put(directory, u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(n), u64(n), u64(directory.length), u64(start), u32(0x07064b50), u32(0), u64(start + directory.length), u32(1), u32(0x06054b50), u16(0), u16(0), u16(0xffff), u16(0xffff), MAX32, MAX32, u16(0));
}
