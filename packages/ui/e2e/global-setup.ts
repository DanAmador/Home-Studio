import type { TestProject } from "vitest/node";
import { startStudio, type Studio } from "./studio";

declare module "vitest" {
  export interface ProvidedContext {
    studio: Studio;
  }
}

/** One studio for the whole run: built, started and seeded once, stopped and removed at the end. */
export default async function setup(project: TestProject) {
  const studio = await startStudio();
  project.provide("studio", { url: studio.url, root: studio.root });
  return () => studio.stop();
}
