import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";

/** The UI's dev server. Its proxy has `changeOrigin: false`, so the engine sees the browser's own Host and Origin. */
export const UI_DEV_PORT = 4711;

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Refuses a request that didn't come to this engine by its loopback name, and a write whose
 * `Origin` isn't one too, so a web page can't drive it. The engine binds 127.0.0.1, but a page
 * on a name that DNS later points at 127.0.0.1 (rebinding) reaches it with its own Host, and
 * `POST /api/films` would put the owner's Editor into Play mode. A browser always sends
 * `Origin` on a cross-site write; Node's fetch, curl and the tests send none.
 *
 * Registered on the root instance before any route, so a shell's routes and the UI's
 * catch-all are covered, and a path no route answers is refused before it is a 404.
 */
export function guardHosts(app: FastifyInstance, enginePort: number): void {
  /** The ports a client of this engine names: its configured one, the one it listens on, and the UI's dev server. */
  const allowed = (): Set<string> => {
    const address = app.server.address() as AddressInfo | string | null;
    const bound = typeof address === "object" && address !== null ? [address.port] : [];
    // HOMESTUDIO_UI_PORT: a second UI (a worktree's) beside the owner's, for an engine started with it.
    const second = Number(process.env.HOMESTUDIO_UI_PORT) || null;
    return new Set([enginePort, ...bound, UI_DEV_PORT, ...(second ? [second] : [])].flatMap((port) => LOOPBACK.map((name) => `${name}:${port}`)));
  };

  app.addHook("onRequest", async (req, reply) => {
    const hosts = allowed();
    const host = req.headers.host?.toLowerCase();
    if (host === undefined || !hosts.has(host)) {
      return reply.code(403).send({ error: "forbidden", message: `This engine answers only to ${LOOPBACK[0]}, localhost and [::1], not Host "${req.headers.host ?? ""}".` });
    }
    if (req.method === "GET" || req.method === "HEAD") return;
    const origin = req.headers.origin;
    if (origin !== undefined && !hosts.has(hostOfOrigin(origin))) {
      return reply.code(403).send({ error: "forbidden", message: `A write from Origin "${origin}" is refused: only a page of this engine or its UI may make one.` });
    }
    // A composition's own page is of this engine's address too (#688); its policy keeps its script off the
    // routes, and a write that still says it came from one (a page served without it) is refused here.
    if (fromComposition(req.headers.referer)) {
      return reply.code(403).send({ error: "forbidden", message: "A write from a composition's own page is refused: a composition plays, it doesn't edit." });
    }
  });
}

/** `localhost:4711` for `http://localhost:4711`; something no host matches for anything else (`null`, https, a mangled value). */
function hostOfOrigin(origin: string): string {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" ? url.host.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** Whether a Referer is a composition's own file, as the player shows it (`/api/compositions/<name>/files/…`). */
function fromComposition(referer: string | undefined): boolean {
  if (!referer) return false;
  try {
    return /^\/api\/compositions\/[^/]+\/files\//.test(new URL(referer).pathname);
  } catch {
    return false;
  }
}
