import { readFile } from "node:fs/promises";
import { Held } from "./held";
import { stampNow } from "./remembered";

/**
 * Files as last read, answered again without opening them while they are the same file (`stampNow`): one edit asks for the same
 * record, page and scene files many times over. Each ask looks at the file's stamp, so a write by anything at all shows at the
 * next one. For what a composition is made of (its pages, records and words), never for footage.
 * On Windows, whose file times move 16 ms at a time, one that comes within that of the last and is exactly as long doesn't show.
 */

interface File {
  stamp: string;
  bytes: Buffer;
  text?: string;
}

const LIMIT = 64 * 2 ** 20;
const FILES = new Held<File>(LIMIT, (f) => f.bytes.byteLength);
/** The reads under way, by file and stamp: two asking at once open it once. */
const reading = new Map<string, Promise<File>>();

async function fileAt(at: string): Promise<File> {
  // The stamp first: a write during the read then shows at the next ask.
  const stamp = stampNow(at);
  const kept = FILES.get(at);
  if (kept?.stamp === stamp) return kept;
  const key = `${stamp} ${at}`;
  const under = reading.get(key);
  if (under) return under;
  const read = readFile(at).then((bytes) => {
    const file: File = { stamp, bytes };
    // One big file is not worth all the others.
    if (stamp !== "none" && bytes.byteLength < LIMIT / 8) FILES.set(at, file);
    return file;
  });
  reading.set(key, read);
  try {
    return await read;
  } finally {
    reading.delete(key);
  }
}

/** A file's bytes, as `readFile` answers them (it throws as that does). They are shared: never change them. */
export const keptBytes = async (at: string): Promise<Buffer> => (await fileAt(at)).bytes;

/** A file's text, as `readFile(at, "utf8")` answers it. */
export async function keptText(at: string): Promise<string> {
  const file = await fileAt(at);
  return (file.text ??= file.bytes.toString("utf8"));
}

/**
 * `text`, just written to `at` by a rename of the file whose stamp was `staged`, kept as its content: an edit reads back what it
 * wrote. Only while `at` is still that very file, by its inode, size and time (a rename changes the last of the stamp alone).
 */
export function keepWritten(at: string, text: string, staged: string): void {
  const stamp = stampNow(at);
  const same = (s: string) => s.split(":").slice(0, 3).join(":");
  const bytes = Buffer.from(text);
  if (staged !== "none" && same(stamp) === same(staged) && bytes.byteLength < LIMIT / 8) FILES.set(at, { stamp, bytes, text });
}
