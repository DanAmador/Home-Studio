import { startProgram } from "../processes";
import { ACCOUNT_ENV, scanAgents, type ScanOptions } from "./scan";

/** Starts a sign-in command and waits until it runs or fails, so a program that can't be run is an answer and never a crash. */
function launch(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = startProgram(command, args, { detached: true, stdio: "ignore", env });
      child.once("spawn", () => {
        child.unref();
        resolve(null);
      });
      child.on("error", (error) => resolve(error.message));
    } catch (error) {
      resolve((error as Error).message);
    }
  });
}

/** Opens the sign-in of an agent found here, by its id: the same on Setup, in Settings and beside a Run that waits on it (769, 755). */
export async function signInAgent(id: string, options: ScanOptions = {}): Promise<{ status: 200 | 404 | 500; message: string }> {
  const agent = scanAgents(options).find((a) => a.id === id);
  if (!agent || agent.kind === "agy") return { status: 404, message: "That agent is not installed here." };
  const env = options.env ?? process.env;
  const failed = await launch(agent.command, agent.kind === "claude" ? ["auth", "login"] : ["login"], agent.folder ? { ...env, [ACCOUNT_ENV[agent.kind]]: agent.folder } : env);
  if (failed !== null) return { status: 500, message: `Could not start ${agent.name} sign-in: ${failed}` };
  return { status: 200, message: `Opened ${agent.name} sign-in. Finish in your browser, then come back here.` };
}
