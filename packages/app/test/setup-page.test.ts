import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveConfig } from "../../engine/src/config";
import { loadConfiguration } from "../../engine/src/configuration";
import { modelDownloads } from "../../engine/src/compositions/transcript";
import { createSetupServer, SETUP_PAGE } from "../src/setup-page";

const dirs: string[] = [];
afterAll(async () => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

/** Minimal DOM that tracks `activeElement` and drops focus if the focused node is removed or replaced, matching a browser. */
function makeDom() {
  class Node {
    parentNode: El | null = null;
    protected _text = "";
    constructor(text = "") {
      this._text = text;
    }
    get textContent(): string {
      return this._text;
    }
    set textContent(v: string) {
      this._text = String(v);
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      if (contains(this, doc.activeElement)) doc.activeElement = doc.body;
      this.parentNode = null;
    }
  }
  class El extends Node {
    children: Node[] = [];
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    className = "";
    max = 0;
    value = 0;
    checked = true;
    onclick: ((e: { target: El }) => unknown) | null = null;
    constructor(public tagName: string) {
      super("");
    }
    override get textContent(): string {
      return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text;
    }
    override set textContent(v: string) {
      for (const c of this.children) {
        if (contains(c, doc.activeElement)) doc.activeElement = doc.body;
        c.parentNode = null;
      }
      this.children = [];
      this._text = String(v);
    }
    setAttribute(k: string, v: string) {
      this.attrs[k] = String(v);
    }
    getAttribute(k: string) {
      return this.attrs[k] ?? null;
    }
    appendChild(n: Node) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.push(n);
      return n;
    }
    prepend(n: Node) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      this.children.unshift(n);
    }
    replaceChildren(...nodes: Node[]) {
      const kept = new Set(nodes);
      for (const c of [...this.children]) {
        if (!kept.has(c) && contains(c, doc.activeElement)) doc.activeElement = doc.body;
        c.parentNode = null;
      }
      this.children = [];
      this._text = "";
      for (const n of nodes) this.appendChild(n);
    }
    focus() {
      if (contains(doc.body, this)) doc.activeElement = this;
    }
    querySelector(sel: string): El | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): El[] {
      const out: El[] = [];
      const match = (e: El) => {
        if (sel.startsWith("[data-")) {
          const m = /^\[data-([a-z-]+)(?:="([^"]*)")?\]$/i.exec(sel);
          if (!m) return false;
          const k = m[1]!.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
          return m[2] === undefined ? k in e.dataset : e.dataset[k] === m[2];
        }
        return e.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = (n: Node) => {
        if (!(n instanceof El)) return;
        for (const c of n.children) {
          if (c instanceof El) {
            if (match(c)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
  }
  const contains = (root: Node, target: Node | null): boolean => {
    for (let cur = target; cur; cur = cur.parentNode) if (cur === root) return true;
    return false;
  };
  const body = new El("body");
  const doc = {
    body,
    activeElement: body as El,
    createElement: (tag: string) => new El(tag),
    createTextNode: (text: string) => new Node(text),
  };
  const ids = ["net", "live", "programs", "agents", "agentnote", "downloads", "updates", "go", "gonote"] as const;
  const els = Object.fromEntries(ids.map((id) => [id, body.appendChild(new El(id === "programs" || id === "agents" || id === "downloads" ? "ul" : id === "updates" ? "input" : "p")) as El])) as Record<(typeof ids)[number], El>;
  return { doc, els };
}

/** Runs the page's script against the DOM and controllable /api/setup and /api/agents answers; `tick` advances one 1 s poll. */
async function mount(getSetup: () => unknown, getAgents: () => unknown[] = () => []) {
  const script = /<script>([\s\S]*)<\/script>/.exec(SETUP_PAGE)![1]!;
  const { doc, els } = makeDom();
  const requests: { url: string; method: string; body?: string }[] = [];
  const fetch = async (url: string, init?: { method?: string; body?: string }) => {
    requests.push({ url, method: init?.method ?? "GET", body: init?.body });
    if (url === "/api/agents") return { ok: true, json: async () => ({ agents: getAgents() }) };
    if (url === "/api/setup/signin") return { ok: true, json: async () => ({ ok: true, message: "Opened sign-in." }) };
    return { ok: true, json: async () => getSetup() };
  };
  const timers: { fn: () => void; ms: number }[] = [];
  const storage = new Map<string, string>();
  const localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) };
  const run = new Function(...Object.keys(els), "document", "fetch", "setTimeout", "location", "localStorage", script);
  run(...Object.values(els), doc, fetch, (fn: () => void, ms: number) => timers.push({ fn, ms }), {}, localStorage);
  await new Promise((r) => setTimeout(r, 0));
  const tick = async () => {
    const next = timers.splice(0);
    for (const t of next) t.fn();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { doc, els, tick, requests, storage };
}

describe("Setup page", () => {
  it("lists comedian's real model downloads with sizes, Whisper optional for German, and no sha1 text", async () => {
    const models = await mkdtemp(path.join(tmpdir(), "hs-setup-"));
    dirs.push(models);
    const downloads = modelDownloads(models, loadConfiguration("comedian")).map((d) => ({
      id: d.id,
      name: d.name,
      why: d.why,
      optional: Boolean(d.optional),
      bytes: d.bytes,
      here: false,
      running: false,
      done: 0,
      error: null,
    }));
    expect(downloads.length).toBe(5);
    const { els } = await mount(() => ({
      online: true,
      programs: [{ id: "ffmpeg", name: "ffmpeg", ok: true, detail: "Included with HomeStudio" }],
      downloads,
    }));
    expect(els.programs.textContent).toContain("Found ffmpeg — Included with HomeStudio");
    expect(els.downloads.textContent).not.toMatch(/sha1/i);
    expect(SETUP_PAGE).not.toMatch(/sha1/i);
    expect(els.downloads.textContent).toContain("Parakeet");
    expect(els.downloads.textContent).toContain("Speakers");
    expect(els.downloads.textContent).toContain("Audience laughs");
    expect(els.downloads.textContent).toContain("People framing");
    expect(els.downloads.textContent).toContain("Whisper large-v3 (3.1 GB, optional) Only for German.");
    for (const d of downloads) {
      const btn = els.downloads.querySelector(`[data-download="${d.id}"]`);
      expect(btn?.textContent).toBe("Download");
    }
  });

  it("keeps keyboard focus on the Download button after 5 seconds of 1 s polling", async () => {
    const setup = {
      online: true,
      programs: [{ id: "ffmpeg", name: "ffmpeg", ok: true, detail: "Included with HomeStudio" }],
      downloads: [
        { id: "parakeet", name: "Parakeet (English speech)", why: "Turns speech into words and captions.", optional: false, bytes: 670_478_772, here: false, running: false, done: 0, error: null },
        { id: "whisper-large-v3", name: "Whisper large-v3", why: "Only for German.", optional: true, bytes: 3_095_033_483, here: false, running: false, done: 0, error: null },
      ],
    };
    const { doc, els, tick } = await mount(() => setup);
    const btn = els.downloads.querySelector('[data-download="parakeet"]')!;
    expect(btn).toBeTruthy();
    btn.focus();
    expect(doc.activeElement).toBe(btn);
    // Simulate 5 seconds of 1-second polling.
    for (let s = 1; s <= 5; s++) {
      await tick();
      expect(doc.activeElement, `focus lost at ${s} s`).toBe(btn);
    }
  });

  it("shows a Sign in button for an unsigned-in agent with no terminal command to type", async () => {
    const setup = { online: true, programs: [], downloads: [] };
    const agent = { signedIn: true, note: null, chosen: false };
    const { els, requests } = await mount(
      () => setup,
      () => [
        { ...agent, id: "codex", kind: "codex", name: "Codex", chosen: true },
        { ...agent, id: "claude", kind: "claude", name: "Claude Code", signedIn: false, note: 'Not signed in. Run "claude auth login" in a terminal.' },
        { ...agent, id: "agy", kind: "agy", name: "Antigravity", signedIn: null, note: "Antigravity runs without asking permission" },
      ],
    );
    expect(els.agents.textContent).toContain("Codex Signed in In use");
    expect(els.agents.textContent).not.toContain("claude auth login");
    expect(els.agents.textContent).toContain("Not signed in yet.");
    const signInBtn = els.agents.querySelector('[data-signin="claude"]')!;
    expect(signInBtn?.textContent).toBe("Sign in");
    await els.agents.onclick?.({ target: signInBtn });
    expect(requests.some((r) => r.url === "/api/setup/signin" && r.method === "POST")).toBe(true);
    expect(els.agentnote.textContent).toContain("Opened sign-in");
    expect(els.agents.textContent).toContain("Antigravity runs without asking permission");
    expect((await mount(() => setup)).els.agents.textContent).toContain("None found");
  });

  it("offers Retry after a failed download and announces progress politely", async () => {
    let state = { id: "parakeet", name: "Parakeet", why: "w", optional: false, bytes: 670_000_000, here: false, running: true, done: 200_000_000, error: null as string | null };
    const { els, tick } = await mount(() => ({ online: true, programs: [], downloads: [state] }));
    expect(SETUP_PAGE).toContain('aria-live=polite');
    expect(els.live.textContent).toContain("Parakeet 25 percent downloaded");
    state = { ...state, running: false, error: "the network dropped" };
    await tick();
    expect(els.downloads.querySelector('[data-download="parakeet"]')?.textContent).toBe("Retry");
    expect(els.live.textContent).toContain("Parakeet failed: the network dropped");
  });

  it("includes a ticked update-notice checkbox and sends its state on continue (770)", async () => {
    expect(SETUP_PAGE).toMatch(/<input id=updates type=checkbox checked>/);
    expect(SETUP_PAGE).toContain("GitHub's latest release");
    expect(SETUP_PAGE).toContain("sends nothing about you");
    const { els, requests, storage } = await mount(() => ({ online: true, programs: [], downloads: [] }));
    await els.go.onclick?.({ target: els.go });
    const req1 = requests.find((r) => r.url === "/api/setup/continue");
    expect(req1?.body).toBe(JSON.stringify({ updateNotice: true }));
    expect(storage.get("homestudio.updateNotice")).toBe("on");

    els.updates.checked = false;
    await els.go.onclick?.({ target: els.go });
    const req2 = requests.filter((r) => r.url === "/api/setup/continue").at(-1);
    expect(req2?.body).toBe(JSON.stringify({ updateNotice: false }));
    expect(storage.get("homestudio.updateNotice")).toBe("off");
  });
});

describe("Setup server POST /api/setup/continue", () => {
  it("persists updateNotice to homestudio.config.json without losing other settings (770)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-setup-continue-"));
    dirs.push(dir);
    const configFile = path.join(dir, "homestudio.config.json");
    await writeFile(configFile, `${JSON.stringify({ port: 4710, producers: [], configuration: "comedian" }, null, 2)}\n`);
    const config = {
      ...resolveConfig({ store: path.join(dir, "store"), cacheDir: path.join(dir, "cache"), port: 4710, producers: [] }, dir),
      file: configFile,
    };
    const server = createSetupServer(config, async () => undefined);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/api/setup/continue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updateNotice: true }),
      });
      expect(res.status).toBe(200);
      const saved = JSON.parse(await readFile(configFile, "utf8")) as Record<string, unknown>;
      expect(saved).toEqual({ port: 4710, producers: [], configuration: "comedian", updateNotice: true });
    } finally {
      server.close();
    }
  });
});

const WINDOWS = process.platform === "win32";

describe("Setup server POST /api/setup/signin", () => {
  async function startSetup(env: NodeJS.ProcessEnv, home: string) {
    const dir = await mkdtemp(path.join(tmpdir(), "hs-setup-srv-"));
    dirs.push(dir);
    const config = resolveConfig(
      {
        store: path.join(dir, "store"),
        cacheDir: path.join(dir, "cache"),
        port: 4710,
        host: "127.0.0.1",
        producers: [],
      },
      dir,
    );
    const server = createSetupServer(config, async () => undefined, { env, home });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
    return { base, close, dir };
  }

  it("answers with an error and keeps running when the agent binary cannot be executed", async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "hs-bad-claude-"));
    const home = await mkdtemp(path.join(tmpdir(), "hs-home-"));
    dirs.push(bin, home);
    // A script whose interpreter isn't here (Linux hands a file of junk to sh, which starts); on Windows, an .exe that is no program.
    const claude = path.join(bin, WINDOWS ? "claude.exe" : "claude");
    await writeFile(claude, WINDOWS ? Buffer.from([0x00, 0x01, 0x02, 0x03]) : "#!/no/such/interpreter\n");
    await chmod(claude, 0o755);
    const { base, close } = await startSetup({ ...process.env, PATH: bin }, home);
    try {
      const res = await fetch(`${base}/api/setup/signin`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "claude" }),
      });
      const body = (await res.json()) as { ok?: boolean; message?: string };
      expect(res.status).toBe(500);
      expect(body.ok).toBe(false);
      expect(body.message).toMatch(/Could not start Claude Code sign-in/i);
      expect(body.message).not.toMatch(/Opened/i);
      // The Setup server stayed up after the failed start.
      const stillUp = await fetch(`${base}/`);
      expect(stillUp.status).toBe(200);
    } finally {
      await close();
    }
  });

  it("starts the agent sign-in command with auth login, and rejects missing or unknown ids", async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "hs-good-claude-"));
    const home = await mkdtemp(path.join(tmpdir(), "hs-home-"));
    dirs.push(bin, home);
    const argsFile = path.join(bin, "args.txt");
    const claude = path.join(bin, WINDOWS ? "claude.cmd" : "claude");
    await writeFile(claude, WINDOWS ? `@echo %~1>"${argsFile}"\r\n@echo %~2>>"${argsFile}"\r\n` : `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\n`);
    await chmod(claude, 0o755);
    const { base, close } = await startSetup({ ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` }, home);
    try {
      const bad = await fetch(`${base}/api/setup/signin`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(bad.status).toBe(400);
      const missing = await fetch(`${base}/api/setup/signin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "codex-missing" }) });
      expect(missing.status).toBe(404);
      const res = await fetch(`${base}/api/setup/signin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "claude" }) });
      const body = (await res.json()) as { ok?: boolean; message?: string };
      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.message).toMatch(/Opened Claude Code sign-in/i);
      let recorded = "";
      for (let i = 0; i < 40; i++) {
        recorded = await readFile(argsFile, "utf8").catch(() => "");
        if (recorded.includes("login")) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(recorded.trim().split(/\s*\n/)).toEqual(["auth", "login"]);
    } finally {
      await close();
    }
  });
});
