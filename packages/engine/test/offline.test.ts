import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { slidesPage } from "../src/carousel/slides";
import { fontImport } from "../src/compositions/captions";
import { copyGsapTo, fontCss, registerFonts, shippedFace } from "../src/offline";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
});
const scratch = async () => {
  const f = await mkdtemp(path.join(tmpdir(), "offline-"));
  folders.push(f);
  return f;
};

describe("the studio with no internet (699)", () => {
  it("ships the animation library beside a page, and the page names that copy", async () => {
    const dir = await scratch();
    await copyGsapTo(dir);
    expect((await readFile(path.join(dir, "gsap.min.js"), "utf8")).length).toBeGreaterThan(10000);
    const page = slidesPage([], []);
    expect(page).toContain('<script src="gsap.min.js"></script>');
    expect(page).not.toMatch(/https?:\/\//);
  });

  it("writes a shipped family as a face of its own and asks Google only for the others", async () => {
    const dir = await scratch();
    await writeFile(path.join(dir, "x.woff2"), "wOF2-bytes");
    const only = (id: string) => {
      if (id.startsWith("@fontsource/lilita-one/")) return path.join(dir, "x.woff2");
      throw new Error("not shipped");
    };
    const face = shippedFace("Lilita One", only)!;
    expect(face).toContain('font-family: "Lilita One"');
    expect(face).toContain(`base64,${Buffer.from("wOF2-bytes").toString("base64")}`);
    expect(face).not.toContain("http");
    const css = fontCss(["Lilita One", "Some Rare Font", "Lilita One"], only);
    expect(css.startsWith('@import url("https://fonts.googleapis.com/css2?family=Some+Rare+Font&display=swap");')).toBe(true);
    expect(css.match(/@font-face/g)).toHaveLength(1);
    expect(shippedFace("../etc/passwd", only)).toBeNull();
  });

  it("serves the stylesheet to the studio's player, and an unshipped family falls back to its name", async () => {
    const app = Fastify();
    registerFonts(app);
    const res = await app.inject({ url: "/api/fonts.css?family=Zzz+Not+Shipped&family=%3Cbad%3E" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/css");
    expect(res.body).toBe(fontImport("Zzz Not Shipped"));
    await app.close();
  });
});

describe("the shipped fonts (699), from the real @fontsource packages", () => {
  it("writes the common brand fonts as faces of their own, with no outside address", async () => {
    const { fontCss } = await import("../src/offline.js");
    const css = fontCss(["Bebas Neue", "Inter", "Anton", "Oswald", "Montserrat", "Poppins", "Roboto", "Playfair Display", "DM Sans", "Space Grotesk", "Archivo Black", "Open Sans", "Lato"]);
    expect(css).not.toContain("http");
    expect(css.match(/@font-face/g)).toHaveLength(13);
    expect(css).toContain('font-family: "Bebas Neue"');
    expect(css).toContain("data:font/woff2;base64,");
  });
});
