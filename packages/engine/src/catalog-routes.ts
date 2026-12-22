import type { FastifyInstance } from "fastify";
import type { CatalogQuery } from "@homestudio/contract/catalog";
import { Catalog, CatalogUnavailable } from "./catalog";
import type { Stills } from "./catalog-stills";
import { sendFile } from "./files";

/**
 * `GET /api/hyperframes/catalog?q=&tag=&type=`: HyperFrames' registry catalog (HomeStudio#119) searched by
 * words, by tag and by kind. It is not `/api/catalog`, which has been a producer's catalog (what a recipe's
 * parameters can name) since before this one; the two share a word and nothing else. Read-only: nothing is
 * installed or written. 502 when HyperFrames can't be asked and nothing has been read yet.
 */
export function registerCatalog(app: FastifyInstance, catalog: Catalog = new Catalog(), stills?: Stills): void {
  const query = {
    type: "object",
    additionalProperties: false,
    properties: { q: { type: "string", maxLength: 200 }, tag: { type: "string", maxLength: 100 }, type: { enum: ["block", "component"] } },
  } as const;
  app.get<{ Querystring: CatalogQuery }>("/api/hyperframes/catalog", { schema: { querystring: query } }, async (req, reply) => {
    try {
      return await catalog.search(req.query);
    } catch (error) {
      if (error instanceof CatalogUnavailable) return reply.code(502).send({ error: "catalog_unavailable", message: error.message });
      throw error;
    }
  });
  if (!stills) return;
  // A picture of a block the registry has none of (HomeStudio#135): asked for by the tile that is on screen, made one at a time in a throwaway folder.
  const noBlock = (name: string) => ({ error: "not_a_block", message: `"${name}" is not a block of HyperFrames' registry, and only a block is given a picture.` });
  app.post<{ Params: { name: string } }>("/api/hyperframes/stills/:name", async (req, reply) => {
    try {
      const state = await stills.ask(req.params.name);
      return state ? { state } : reply.code(404).send(noBlock(req.params.name));
    } catch (error) {
      if (error instanceof CatalogUnavailable) return reply.code(502).send({ error: "catalog_unavailable", message: error.message });
      throw error;
    }
  });
  app.get<{ Params: { name: string } }>("/api/hyperframes/stills/:name/picture", async (req, reply) => {
    if (!(await stills.has(req.params.name))) return reply.code(404).send({ error: "no_picture", message: `There is no picture of "${req.params.name}" yet.` });
    return sendFile(req, reply, stills.file(req.params.name), "image/jpeg");
  });
}
