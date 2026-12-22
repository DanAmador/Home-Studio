import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { WebRecorder } from "@homestudio/contract/browser";

/** The producer's folder: its performances go in `videos/<name>/`, its recipes beside this file. */
const root = fileURLToPath(new URL("..", import.meta.url));

/** The recipe written from a performance: one that films a little of the page. */
const recipeSource = (about: string) => `export default {
  about: ${JSON.stringify(about || "Recorded.")},
  async stage(page, { url }) {
    await page.goto(url);
  },
  async film(camera) {
    await camera.hold(2);
  },
};
`;

/**
 * A recorder with no window: its scripts stand for a person. `wait` keeps recording until
 * HomeStudio cancels; anything else plays one clip with a moment, and keeps it on Done.
 */
const recorder: WebRecorder = {
  async record({ name, about = "", script }, { progress, signal }) {
    progress({ type: "recording" });
    if (script === "wait") {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      return { state: "cancelled", message: "Cancelled: nothing was kept." };
    }
    if (script === "throw") throw new Error("the window wouldn't open");
    progress({ type: "clip", clip: "clip-1" });
    progress({ type: "moment", name: "hello" });
    progress({ type: "stopped", clip: "clip-1", title: "Say hello" });
    const performance = path.join("videos", name, `${name}.recording.json`);
    await mkdir(path.join(root, "videos", name), { recursive: true });
    await writeFile(path.join(root, performance), JSON.stringify({ version: 1, video: name, about, events: [] }));
    await writeFile(path.join(root, "homestudio", `${name}.recipe.ts`), recipeSource(about));
    return { state: "done", performance, recipe: name, clips: 1 };
  },
};

export default recorder;
