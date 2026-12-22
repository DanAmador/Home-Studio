import { realpath } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { ProducerThemeSummary } from "@homestudio/contract/api";
import type { ResolvedProducer } from "./config";
import { sendFile } from "./files";

/** What a theme's folder may hold: its CSS, its fonts and its pictures. Anything else isn't served. */
const MEDIA: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const base = (id: string) => `/api/producers/${encodeURIComponent(id)}/theme`;

/** A producer's theme as the studio loads it: where its CSS and logo are served, and its scheme (HomeStudio#94). */
export function themeSummary(producer: ResolvedProducer): ProducerThemeSummary | null {
  const theme = producer.theme;
  if (!theme) return null;
  const folder = path.dirname(theme.css);
  const url = (file: string) => `${base(producer.id)}/${path.relative(folder, file).split(path.sep).map(encodeURIComponent).join("/")}`;
  return { css: url(theme.css), logo: theme.logo ? url(theme.logo) : null, scheme: theme.scheme };
}

/**
 * Serves each producer's theme folder, read-only (HomeStudio#94): the folder its CSS is in, inside
 * its own, so the CSS's `url(./fonts/…)` resolves beside it. Nothing outside that folder, nothing a
 * page doesn't load as a style, font or picture.
 */
export function registerThemes(app: FastifyInstance, producerOf: (id: string) => ResolvedProducer | null): void {
  app.get<{ Params: { id: string; "*": string } }>("/api/producers/:id/theme/*", async (req, reply) => {
    const missing = () => reply.code(404).send({ error: "not_found", message: `${req.params["*"]} isn't in ${req.params.id}'s theme.` });
    const theme = producerOf(req.params.id)?.theme;
    if (!theme) return reply.code(404).send({ error: "not_found", message: `${req.params.id} has no theme.` });
    const type = MEDIA[path.extname(req.params["*"]).toLowerCase()];
    if (!type) return missing();
    let folder: string;
    let file: string;
    try {
      folder = await realpath(path.dirname(theme.css));
      file = await realpath(path.resolve(folder, req.params["*"]));
    } catch {
      return missing();
    }
    if (!file.startsWith(folder + path.sep)) return missing();
    return sendFile(req, reply, file, type);
  });
}
