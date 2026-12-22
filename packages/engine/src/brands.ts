import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { scratchDir } from "./scratch";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import * as z from "zod/v4";
import type { BrandKit, BrandKitList, MadeBy, SaveBrandKit } from "@homestudio/contract/api";
import { activeConfiguration, offersLook } from "./configuration";
import { FONT_FAMILY } from "./compositions/captions";
import { SHOT_SEGMENT } from "./experiments";
import { lintScene } from "./compositions/scene-shots";
import { sendFile } from "./files";
import { TOOL_HEADER, type ToolDeclaration } from "./operations";
import { madeByNow } from "./made-by";
import { Store, StoreError } from "./store";
import { moveFile, replaceFile } from "./replace-file";

/**
 * Brand kits (prep-recipes#178): what a show or a channel looks like, as values, so a look made from one dresses a
 * composition in it and a second brand with other colours needs no code. Kept as the formulas are: one file each,
 * `<store>/brands/<id>.json`, written whole and atomically, its id a file name (`SHOT_SEGMENT`), and its picture (a
 * logo or a poster) beside it as `<store>/brands/<id>.<ext>`. Nothing here, nor in the look, names a brand.
 *
 * Every colour is a hex colour and every font a family name of letters, digits and spaces: they are written into a
 * stylesheet, so nothing that could end a declaration is kept. A kit is checked again as it is read (`kitOf`), so a
 * hand-edited file is held to the same rules as a saved one, and its picture is only ever `<id>.png|jpg|webp` beside it.
 * No SVG: a picture served from the engine's origin must not be able to run script.
 */

export const BRANDS = "brands";

export class BrandError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "BrandError";
  }
}

const HEX = /^#[0-9a-fA-F]{3,8}$/;

/** The pictures a brand may keep, by the type they are sent as. */
export const PICTURE_TYPES: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};
const MEDIA: Record<string, string> = Object.fromEntries(Object.entries(PICTURE_TYPES).map(([type, ext]) => [ext, type]));

/** A kit's values checked before they are kept: each refusal names the field. */
function checked(id: string, body: SaveBrandKit): Omit<BrandKit, "id" | "savedAt" | "picture"> {
  if (!SHOT_SEGMENT.test(id)) throw new BrandError(400, `"${id}" can't name a brand: lowercase letters, digits and single dashes.`);
  const name = body.name?.trim();
  if (!name) throw new BrandError(400, "A brand has a name.");
  const c = body.colours ?? ({} as SaveBrandKit["colours"]);
  for (const key of ["background", "title", "shadow", "text"] as const) if (!HEX.test(c[key] ?? "")) throw new BrandError(400, `colours.${key} is a hex colour (#rgb, #rrggbb or with alpha).`);
  if (c.backgroundTo !== undefined && !HEX.test(c.backgroundTo)) throw new BrandError(400, "colours.backgroundTo is a hex colour.");
  const f = body.fonts ?? ({} as SaveBrandKit["fonts"]);
  if (!FONT_FAMILY.test(f.display ?? "")) throw new BrandError(400, "fonts.display is a font family's name: letters, digits and spaces (a Google Fonts family, which the renderer fetches by its name).");
  if (f.text !== undefined && !FONT_FAMILY.test(f.text)) throw new BrandError(400, "fonts.text is a font family's name: letters, digits and spaces.");
  const tagline = body.tagline?.trim();
  const call = body.call?.trim();
  return {
    name,
    ...(tagline ? { tagline } : {}),
    colours: { background: c.background, ...(c.backgroundTo ? { backgroundTo: c.backgroundTo } : {}), title: c.title, shadow: c.shadow, text: c.text },
    fonts: { display: f.display, ...(f.text ? { text: f.text } : {}) },
    ...(call ? { call } : {}),
  };
}

/** The placeholders a brand's own end card may use; a look fills each (`looks.ts`), and a saved card is linted with these samples. */
export const END_CARD_PLACEHOLDERS = ["slot", "seconds", "width", "height", "picture"] as const;
const END_SAMPLES: Record<(typeof END_CARD_PLACEHOLDERS)[number], string> = { slot: "look-end", seconds: "3", width: "1080", height: "1920", picture: "look/brand.png" };
/** An end card's HTML with each `{{name}}` put as the values say. */
export const fillEndCard = (html: string, values: Record<string, string | number>): string => html.replace(/\{\{(\w+)\}\}/g, (all, key: string) => (key in values ? String(values[key]) : all));

const ignoreMissing = (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
};

/** The one picture file a kit may name: its own id with a picture's extension, in `brands/` and nowhere else. */
function pictureOf(id: string, raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const ext = path.extname(raw).toLowerCase();
  return raw === `${id}${ext}` && Object.values(PICTURE_TYPES).includes(ext) ? raw : undefined;
}

/** The one end card file a kit may name: `<id>.endcard.html`, in `brands/` and nowhere else. */
const endCardOf = (id: string, raw: unknown): string | undefined => (raw === `${id}.endcard.html` ? raw : undefined);

/**
 * A kit as it is read from disk, held to the rules a saved one is (`checked`): a colour that isn't hex or a font that
 * could end a declaration refuses the whole kit (409, naming the field), and a picture that isn't the kit's own file
 * is left out. Its id is the file's name, whatever the file says.
 */
function kitOf(id: string, raw: unknown): BrandKit {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BrandError(409, `${BRANDS}/${id}.json isn't a brand kit.`);
  const r = raw as Record<string, unknown>;
  let values: Omit<BrandKit, "id" | "savedAt" | "picture">;
  try {
    values = checked(id, {
      name: typeof r.name === "string" ? r.name : "",
      tagline: typeof r.tagline === "string" ? r.tagline : undefined,
      colours: (r.colours && typeof r.colours === "object" ? r.colours : {}) as SaveBrandKit["colours"],
      fonts: (r.fonts && typeof r.fonts === "object" ? r.fonts : {}) as SaveBrandKit["fonts"],
      call: typeof r.call === "string" ? r.call : undefined,
    });
  } catch (error) {
    if (error instanceof BrandError) throw new BrandError(409, `${BRANDS}/${id}.json can't be used: ${error.message}`);
    throw error;
  }
  const picture = pictureOf(id, r.picture);
  const endCard = endCardOf(id, r.endCard);
  return { id, ...values, ...(picture ? { picture } : {}), ...(endCard ? { endCard } : {}), savedAt: typeof r.savedAt === "string" ? r.savedAt : "", ...(r.madeBy && typeof r.madeBy === "object" ? { madeBy: r.madeBy as MadeBy } : {}) };
}

export class Brands {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private rel = (id: string) => `${BRANDS}/${id}.json`;

  /** The kit on disk (or in the active configuration's brand-kits/), checked (`kitOf`); null when outside configuration or absent. */
  private async found(id: string): Promise<BrandKit | null> {
    const config = activeConfiguration();
    if (!offersLook(config, id)) return null;
    const raw = (await this.store.readJson<unknown>(this.rel(id))) ?? config.ownBrands[id] ?? null;
    return raw === null ? null : kitOf(id, raw);
  }

  /** Every brand kit allowed by the active configuration, by name; a file that isn't a kit's is left off. */
  async list(): Promise<BrandKitList> {
    const config = activeConfiguration();
    const storeIds = (await this.store.list(BRANDS)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -".json".length));
    const ids = [...new Set([...storeIds, ...Object.keys(config.ownBrands)])].filter((id) => SHOT_SEGMENT.test(id) && offersLook(config, id));
    const brands = (await Promise.all(ids.map((id) => this.found(id).catch(() => null)))).filter((b): b is BrandKit => b !== null);
    return { brands: brands.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id)) };
  }

  async read(id: string): Promise<BrandKit> {
    const found = SHOT_SEGMENT.test(id) ? await this.found(id) : null;
    if (!found) throw new BrandError(404, `No brand "${id}".`);
    return found;
  }

  /**
   * What a kit had, moved aside to the store's `.trash/brands/<id>-<when>.<ext>` before it is written over: never
   * deleted, as a removed composition's folder isn't. The kit's file is copied (it is written over atomically next);
   * a picture is moved.
   */
  private async toTrash(id: string, files: { copy?: string; move?: string }): Promise<void> {
    const when = this.now().toISOString().replace(/[:.]/g, "-");
    const trash = this.store.path(path.join(".trash", BRANDS));
    await mkdir(trash, { recursive: true });
    if (files.copy) await copyFile(this.store.path(`${BRANDS}/${files.copy}`), path.join(trash, `${id}-${when}${path.extname(files.copy)}`)).catch(ignoreMissing);
    if (files.move) await moveFile(this.store.path(`${BRANDS}/${files.move}`), path.join(trash, `${id}-${when}${path.extname(files.move)}`)).catch(ignoreMissing);
  }

  /**
   * A kit made or written over whole; its picture stays, being put by its own route. Answers it and whether it is new.
   * Over one there is, only with `replace` (409 without), and what it had goes to the trash first.
   */
  async save(id: string, body: SaveBrandKit, options: { replace: boolean } = { replace: true }): Promise<{ brand: BrandKit; made: boolean }> {
    const values = checked(id, body);
    // Read before it is written over, so a file that isn't JSON stops the save and is never replaced unread.
    const before = await this.store.readJson<Partial<BrandKit>>(this.rel(id));
    if (before && !options.replace) throw new BrandError(409, `There is a brand "${id}" already: send replace: true to write over it whole (what it had goes to the store's .trash/brands), or choose another id.`);
    const picture = pictureOf(id, before?.picture);
    const endCard = endCardOf(id, before?.endCard);
    const brand: BrandKit = { id, ...values, ...(picture ? { picture } : {}), ...(endCard ? { endCard } : {}), savedAt: this.now().toISOString(), madeBy: madeByNow(this.now()) };
    if (before) await this.toTrash(id, { copy: `${id}.json` });
    await this.store.writeJson(this.rel(id), brand);
    return { brand, made: !before };
  }

  /** The kit's picture put beside it, in place of the one it had, which goes to the trash with the kit as it was. */
  async putPicture(id: string, type: string, bytes: Buffer): Promise<BrandKit> {
    const brand = await this.read(id);
    const ext = PICTURE_TYPES[type];
    if (!ext) throw new BrandError(400, `A brand's picture is ${Object.keys(PICTURE_TYPES).join(", ")}.`);
    if (!bytes.length) throw new BrandError(400, "Send the picture's bytes as the body.");
    const file = `${id}${ext}`;
    const full = this.store.path(`${BRANDS}/${file}`);
    await mkdir(path.dirname(full), { recursive: true });
    const staged = `${full}.${randomUUID()}.tmp`;
    await writeFile(staged, bytes);
    await this.toTrash(id, { copy: `${id}.json`, ...(brand.picture ? { move: brand.picture } : {}) });
    await replaceFile(staged, full);
    const next: BrandKit = { ...brand, picture: file, savedAt: this.now().toISOString(), madeBy: madeByNow(this.now()) };
    await this.store.writeJson(this.rel(id), next);
    return next;
  }

  /**
   * The kit's own end card put beside it (`<id>.endcard.html`), in place of the one it had, which goes to the trash. Its root
   * says `data-look="end"` (a look finds it again by that), and it is linted as a scene, the placeholders filled with samples;
   * a card that fails either is refused (400) and nothing is written.
   */
  async putEndCard(id: string, html: string): Promise<BrandKit> {
    const brand = await this.read(id);
    if (!html.trim()) throw new BrandError(400, "Send the end card's HTML as the body.");
    if (!/<[a-zA-Z][^<>]*\bdata-look="end"/.test(html)) throw new BrandError(400, 'An end card\'s root says data-look="end": a look finds the card again by it.');
    // A stand-in for the picture a look will copy in, so the lint finds what the card names.
    const sample = await scratchDir("endcard");
    let why: string | null;
    try {
      await mkdir(path.join(sample, "look"), { recursive: true });
      await writeFile(path.join(sample, END_SAMPLES.picture), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
      why = await lintScene(fillEndCard(html, END_SAMPLES), sample);
    } finally {
      await rm(sample, { recursive: true, force: true });
    }
    if (why) throw new BrandError(400, `HyperFrames' lint refused the end card, so nothing was written:\n${why}`);
    const file = `${id}.endcard.html`;
    const full = this.store.path(`${BRANDS}/${file}`);
    await mkdir(path.dirname(full), { recursive: true });
    const staged = `${full}.${randomUUID()}.tmp`;
    await writeFile(staged, html);
    await this.toTrash(id, { copy: `${id}.json`, ...(brand.endCard ? { move: brand.endCard } : {}) });
    await replaceFile(staged, full);
    const next: BrandKit = { ...brand, endCard: file, savedAt: this.now().toISOString(), madeBy: madeByNow(this.now()) };
    await this.store.writeJson(this.rel(id), next);
    return next;
  }

  /** The kit's own end card as written, null when it has none. */
  async endCardHtml(id: string): Promise<string | null> {
    const brand = await this.read(id);
    return brand.endCard ? readFile(this.store.path(`${BRANDS}/${brand.endCard}`), "utf8") : null;
  }

  /** Where a kit's picture is on disk, null when it has none. */
  async picturePath(id: string): Promise<string | null> {
    const brand = await this.read(id);
    return brand.picture ? this.store.path(`${BRANDS}/${brand.picture}`) : null;
  }
}

const HEX_ARG = z.string().regex(HEX);
const TOOLS = {
  list: {
    name: "brands", set: "cues",
    title: "Brand kits",
    effect: "read",
    description: "The brand kits the store keeps: each show's or channel's name, tagline, colours, fonts, call to action and whether it has a picture. A look (`apply_look`) is made from one.",
  },
  save: {
    name: "save_brand", set: "cues",
    title: "Save a brand kit",
    description:
      "Makes a brand kit, or writes over one whole with `replace: true` (refused without it: check `brands` first; what it had goes to the store's trash), by its id (lowercase letters, digits and single dashes): its name, tagline, hex colours (background and backgroundTo for the ground's gradient, title for the display lettering, shadow for its offset shadow and a tag's ground, text for plain words), fonts (Google Fonts families by name: display for names, titles and captions, text for small words) and a call to action. Its picture stays; the owner puts one with the studio.",
    input: {
      id: z.string().describe("The brand's id: lowercase letters, digits and single dashes."),
      name: z.string().min(1).max(100),
      tagline: z.string().max(200).optional(),
      colours: z.object({ background: HEX_ARG, backgroundTo: HEX_ARG.optional(), title: HEX_ARG, shadow: HEX_ARG, text: HEX_ARG }),
      fonts: z.object({ display: z.string().regex(FONT_FAMILY), text: z.string().regex(FONT_FAMILY).optional() }),
      call: z.string().max(200).optional(),
      replace: z.boolean().optional().describe("true to write over a brand kit there is by this id; it is refused without."),
    },
    answers: false,
  },
  endCard: {
    name: "save_brand_end_card", set: "cues",
    title: "Give a brand kit its own end card",
    description:
      'Puts a designed end card on a brand kit (beside its picture; what it had goes to the store\'s trash), which `apply_look` then puts on in place of the stock one. `html` is a scene\'s template: <template id="{{slot}}"> holding a root div with id="{{slot}}-root", data-composition-id="{{slot}}", data-look="end" (required), data-start="0", data-duration="{{seconds}}", data-width="{{width}}", data-height="{{height}}", and a script that sets window.__timelines["{{slot}}"] to a paused gsap timeline. Placeholders a look fills: {{slot}} (in every id), {{seconds}}, {{width}}, {{height}} and {{picture}} (the brand picture\'s path in the composition). It is linted as a scene with sample values; a failing lint, or a root without data-look="end", refuses it and writes nothing.',
    input: { id: z.string().describe("The brand's id."), html: z.string().min(1).describe("The end card's template HTML, with the placeholders.") },
    answers: false,
  },
} satisfies Record<string, ToolDeclaration>;

/** `GET /api/brands`, `GET`/`PUT /api/brands/:id`, and the picture: `PUT /api/brands/:id/picture` (its bytes, typed) and `GET` it. */
export function registerBrands(app: FastifyInstance, brands: Brands): void {
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BrandError) return reply.code(error.status).send({ error: error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "bad_request", message: error.message });
      // A file in brands/ that can't be read is a 409, never overwritten.
      if (error instanceof StoreError) return reply.code(409).send({ error: "conflict", message: error.message });
      throw error;
    }
  };
  const hex = { type: "string", pattern: HEX.source } as const;
  const font = { type: "string", minLength: 1, maxLength: 60 } as const;
  const body = {
    type: "object",
    required: ["name", "colours", "fonts"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 100 },
      tagline: { type: "string", maxLength: 200 },
      colours: {
        type: "object",
        required: ["background", "title", "shadow", "text"],
        additionalProperties: false,
        properties: { background: hex, backgroundTo: hex, title: hex, shadow: hex, text: hex },
      },
      fonts: { type: "object", required: ["display"], additionalProperties: false, properties: { display: font, text: font } },
      call: { type: "string", maxLength: 200 },
      replace: { type: "boolean" },
    },
  } as const;
  app.get("/api/brands", { config: { tool: TOOLS.list } }, async (_req, reply) => run(reply, () => brands.list()));
  app.get<{ Params: { id: string } }>("/api/brands/:id", async (req, reply) => run(reply, () => brands.read(req.params.id)));
  app.put<{ Params: { id: string }; Body: SaveBrandKit }>("/api/brands/:id", { schema: { body }, config: { tool: TOOLS.save } }, async (req, reply) =>
    run(reply, async () => {
      // The owner's page writes over a kit it shows; an agent's call says it means to (`replace`), so a guessed id never loses one.
      const agent = typeof req.headers[TOOL_HEADER] === "string";
      const { brand, made } = await brands.save(req.params.id, req.body, { replace: !agent || req.body.replace === true });
      return reply.code(made ? 201 : 200).send(brand);
    }),
  );
  app.get<{ Params: { id: string } }>("/api/brands/:id/picture", async (req, reply) =>
    run(reply, async () => {
      const file = await brands.picturePath(req.params.id);
      if (!file) return reply.code(404).send({ error: "not_found", message: `${req.params.id} has no picture.` });
      return sendFile(req, reply, file, MEDIA[path.extname(file).toLowerCase()] ?? "application/octet-stream");
    }),
  );
  app.get<{ Params: { id: string } }>("/api/brands/:id/endcard", async (req, reply) =>
    run(reply, async () => {
      const html = await brands.endCardHtml(req.params.id);
      if (html === null) return reply.code(404).send({ error: "not_found", message: `${req.params.id} has no end card.` });
      return reply.type("text/plain; charset=utf-8").send(html);
    }),
  );
  // The card is the body (typed text/html), or `{ html }` as JSON, which is what the tool sends.
  void app.register(async (scope) => {
    scope.addContentTypeParser("text/html", { parseAs: "string", bodyLimit: 4 * 1024 * 1024 }, (_req, text, done) => done(null, text));
    scope.put<{ Params: { id: string }; Body: string | { html?: string } }>("/api/brands/:id/endcard", { bodyLimit: 4 * 1024 * 1024, config: { tool: TOOLS.endCard } }, async (req, reply) =>
      run(reply, async () => {
        const html = typeof req.body === "string" ? req.body : req.body?.html;
        if (typeof html !== "string") throw new BrandError(400, "Send the end card's HTML as the body (text/html), or as { html } in JSON.");
        return brands.putEndCard(req.params.id, html);
      }),
    );
  });
  void app.register(async (scope) => {
    scope.addContentTypeParser(Object.keys(PICTURE_TYPES), { parseAs: "buffer", bodyLimit: 32 * 1024 * 1024 }, (_req, bytes, done) => done(null, bytes));
    scope.put<{ Params: { id: string } }>("/api/brands/:id/picture", { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) =>
      run(reply, async () => {
        if (!Buffer.isBuffer(req.body)) throw new BrandError(400, `Send the picture's bytes as the body, typed ${Object.keys(PICTURE_TYPES).join(", ")}.`);
        return brands.putPicture(req.params.id, (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase(), req.body);
      }),
    );
  });
}
