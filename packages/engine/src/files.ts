import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyReply, FastifyRequest } from "fastify";

export type ByteRange = { start: number; end: number };

/**
 * One `Range: bytes=` spec against a file of `size` bytes. Null means serve the
 * whole file (no header, or a form we don't split); "unsatisfiable" means 416.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a = "", b = ""] = m;
  if (a === "" && b === "") return null;
  let start: number;
  let end: number;
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return "unsatisfiable";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/** Streams a file with Range support, which `<video>` needs to seek. */
export async function sendFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: string,
  contentType: string,
): Promise<FastifyReply> {
  const info = await stat(file);
  const etag = `W/"${info.size}-${Math.floor(info.mtimeMs)}"`;
  reply
    .header("Content-Type", contentType)
    .header("Accept-Ranges", "bytes")
    .header("Cache-Control", "no-cache")
    .header("ETag", etag)
    .header("Last-Modified", info.mtime.toUTCString());
  if (request.headers["if-none-match"] === etag) return reply.code(304).send();

  const range = parseRange(request.headers.range, info.size);
  if (range === "unsatisfiable") {
    return reply.code(416).header("Content-Range", `bytes */${info.size}`).send();
  }
  if (range) {
    return reply
      .code(206)
      .header("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`)
      .header("Content-Length", range.end - range.start + 1)
      .send(createReadStream(file, { start: range.start, end: range.end }));
  }
  return reply.header("Content-Length", info.size).send(createReadStream(file));
}
