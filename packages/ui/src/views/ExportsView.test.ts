import { beforeAll, describe, expect, it, vi } from "vitest";

// The page pulls in the player's custom element, which wants a browser; this test needs only the name function.
let downloadName: typeof import("./ExportsView").downloadName;
beforeAll(async () => {
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("customElements", { define: () => undefined, get: () => undefined });
  ({ downloadName } = await import("./ExportsView"));
  // Compiling the page takes longer than the usual 10 s while the whole suite runs on a busy machine.
}, 60_000);

const base = { title: "The Trailer", composition: "trailer", label: null, range: null, cut: null, format: "16x9", width: 1920, height: 1080, startedAt: "2026-11-13T09:00:00.000Z", enqueuedAt: null };

describe("a download's name (712)", () => {
  it("carries the composition, the cut, the shape and the day, and not render.mp4", () => {
    expect(downloadName(base)).toBe("the-trailer-whole-video-16-9-2026-11-13.mp4");
  });

  it("tells two downloads of one composition apart by their cut and shape", () => {
    const a = downloadName({ ...base, label: "teaser" });
    const b = downloadName({ ...base, label: "teaser", format: "9x16", width: 1080, height: 1920 });
    expect(a).not.toBe(b);
    expect(a).toBe("the-trailer-teaser-16-9-2026-11-13.mp4");
    expect(b).toBe("the-trailer-teaser-9-16-2026-11-13.mp4");
  });
});
