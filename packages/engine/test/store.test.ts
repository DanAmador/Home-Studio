import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { git, GIT_TIMEOUT_MS, GitError, headCommit } from "../src/git";
import { Store, StoreError } from "../src/store";
import { makeStore } from "./fixtures";

let root: string;
let store: Store;

beforeEach(async () => {
  root = await makeStore();
  store = new Store(root);
});

describe("the store", () => {
  it("isn't created by reading it", async () => {
    expect(await store.readJson("producers/arcade/review.json")).toBeNull();
    expect(await store.list("producers/arcade/experiments")).toEqual([]);
    expect(store.exists()).toBe(false);
    expect(existsSync(root)).toBe(false);
  });

  it("is created on first write with its layout and a .gitignore leaving out media and the queue, and no git repo of its own", async () => {
    await store.writeJson("queue/jobs.json", { version: 1, jobs: [] });
    expect(store.exists()).toBe(true);
    for (const dir of ["compositions", "renders", "producers", "queue"]) expect(existsSync(path.join(root, dir)), dir).toBe(true);
    expect(await readFile(path.join(root, ".gitignore"), "utf8")).toBe("*.mp4\nlibrary/\nqueue/\nagents/*.jsonl\nconversations/\nconnections/\ncompositions/*/shots/\ncompositions/*/.hyper/\ncompositions/*/homestudio-made/\ncompositions/*/snapshots/\n");
    // HomeStudio runs no git in its store: the owner commits it by hand when they want a checkpoint.
    expect(existsSync(path.join(root, ".git"))).toBe(false);
  });

  it("is created once, however often it is asked, and keeps a .gitignore the owner changed", async () => {
    await Promise.all([store.ensure(), store.ensure(), store.writeJson("queue/a.json", 1)]);
    await writeFile(path.join(root, ".gitignore"), "*.mp4\n");
    await store.ensure();
    expect(await readFile(path.join(root, ".gitignore"), "utf8")).toBe("*.mp4\n");
    await new Store(root).ensure();
    expect(await readFile(path.join(root, ".gitignore"), "utf8")).toBe("*.mp4\n");
  });

  it("is there once its compositions folder is, and not for a folder holding only something else", async () => {
    await mkdir(path.join(root, "queue"), { recursive: true });
    expect(store.exists()).toBe(false);
    await mkdir(path.join(root, "compositions"));
    expect(store.exists()).toBe(true);
  });

  it("lays out a producer's folders", async () => {
    await store.ensureProducer("arcade");
    for (const dir of ["experiments", "marks"]) expect(existsSync(path.join(root, "producers", "arcade", dir)), dir).toBe(true);
  });

  it("writes JSON as it is read back, two-space indented and ending in a newline, and commits nothing", async () => {
    await store.writeJson("producers/arcade/review.json", { "cover/a": "kept" });
    await store.writeJson("producers/arcade/review.json", { "cover/a": "kept" });
    expect(await store.readJson("producers/arcade/review.json")).toEqual({ "cover/a": "kept" });
    expect(await readFile(path.join(root, "producers/arcade/review.json"), "utf8")).toBe('{\n  "cover/a": "kept"\n}\n');
    expect(existsSync(path.join(root, ".git"))).toBe(false);
  });

  it("writes files at once without losing any", async () => {
    await Promise.all(["a", "b", "c"].map((n) => store.writeJson(`producers/p/experiments/${n}.json`, { recipe: n })));
    expect(await store.list("producers/p/experiments")).toEqual(["a.json", "b.json", "c.json"]);
    expect(await store.readJson("producers/p/experiments/b.json")).toEqual({ recipe: "b" });
  });

  it("leaves a store the owner made a git repo of as the owner left it: nothing staged, nothing committed", async () => {
    await store.ensure();
    await git(root, ["init", "-q", "-b", "main"]);
    await git(root, ["add", "-A"]);
    await git(root, ["commit", "-q", "-m", "Checkpoint"]);
    await store.writeJson("producers/p/review.json", { a: "kept" });
    await store.ignore("library/");
    await store.ignore("compositions/*/renders/");
    expect((await git(root, ["log", "--format=%s"])).trim()).toBe("Checkpoint");
    expect((await git(root, ["diff", "--cached", "--name-only"])).trim()).toBe("");
    expect((await git(root, ["status", "--porcelain"])).split("\n").filter(Boolean).sort()).toEqual([" M .gitignore", "?? producers/"]);
  });

  it("adds a pattern to its .gitignore once, and to a .gitignore without a last newline on a line of its own", async () => {
    await store.ensure();
    await store.ignore("compositions/*/renders/");
    await store.ignore("compositions/*/renders/");
    expect((await readFile(path.join(root, ".gitignore"), "utf8")).split("\n").filter((l) => l === "compositions/*/renders/")).toHaveLength(1);
    await writeFile(path.join(root, ".gitignore"), "*.mp4");
    await store.ignore("queue/");
    expect(await readFile(path.join(root, ".gitignore"), "utf8")).toBe("*.mp4\nqueue/\n");
  });

  it("writes atomically, leaving no temp file behind", async () => {
    await store.writeJson("queue/jobs.json", { version: 1, jobs: [] });
    expect(await readdir(path.join(root, "queue"))).toEqual(["jobs.json"]);
  });

  it("appends lines", async () => {
    await store.appendLine("queue/history.jsonl", '{"a":1}');
    await store.appendLine("queue/history.jsonl", '{"b":2}\n');
    expect(await store.readText("queue/history.jsonl")).toBe('{"a":1}\n{"b":2}\n');
  });

  it("lists the files in a folder, none for a folder that isn't there, and never a temp file", async () => {
    await store.writeJson("producers/p/experiments/b.json", 1);
    await store.writeJson("producers/p/experiments/a.json", 2);
    await store.appendLine("producers/p/experiments/a.json.1234.tmp", "half a write");
    await mkdir(path.join(root, "producers/p/experiments/nested"));
    expect(await store.list("producers/p/experiments")).toEqual(["a.json", "b.json"]);
    expect(await store.list("producers/p/marks")).toEqual([]);
  });

  it("lists only what it can read: a path out of the store or through a file is an error, not an empty folder", async () => {
    await store.writeJson("producers/p/review.json", {});
    await expect(store.list("../..")).rejects.toThrow(StoreError);
    await expect(store.list("producers/p/review.json/inside")).rejects.toThrow(process.platform === "win32" ? /ENOENT/ : /ENOTDIR/);
  });

  it("refuses a path that leaves the store, and a file that isn't JSON", async () => {
    expect(() => store.path("../outside.json")).toThrow(StoreError);
    await store.appendLine("queue/torn.json", "{not json");
    await expect(store.readJson("queue/torn.json")).rejects.toThrow(StoreError);
  });
});

describe("git", () => {
  // Its fake is a #!/bin/sh script, which Windows has no program to start (764): the Mac and Linux jobs prove it.
  it.skipIf(process.platform === "win32")("gives up on a git that doesn't answer in time, so a hung git can't hold the queue", async () => {
    // A git that never answers, first on the PATH.
    const bin = path.join(path.dirname(root), "bin");
    await mkdir(bin);
    await writeFile(path.join(bin, "git"), "#!/bin/sh\nexec sleep 10\n");
    await chmod(path.join(bin, "git"), 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${before}`;
    try {
      const started = performance.now();
      const error = await git(path.dirname(root), ["rev-parse", "HEAD"], 100).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(GitError);
      expect((error as Error).message).toMatch(/didn't answer within 0\.1 s/);
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      process.env.PATH = before;
    }
  });

  it("commits as HomeStudio whatever git identity the environment exports", async () => {
    const repo = path.join(path.dirname(root), "repo");
    await mkdir(repo);
    await git(repo, ["init", "-q", "-b", "main"]);
    await writeFile(path.join(repo, "a.txt"), "a\n");
    const identity = { GIT_AUTHOR_NAME: "Owner", GIT_AUTHOR_EMAIL: "owner@example.com", GIT_COMMITTER_NAME: "Owner", GIT_COMMITTER_EMAIL: "owner@example.com" };
    const before = Object.fromEntries(Object.keys(identity).map((key) => [key, process.env[key]]));
    Object.assign(process.env, identity);
    try {
      await git(repo, ["add", "-A"]);
      await git(repo, ["commit", "-q", "-m", "A"]);
      expect((await git(repo, ["log", "-1", "--format=%an <%ae>"])).trim()).toBe("HomeStudio <homestudio@localhost>");
      expect((await git(repo, ["log", "-1", "--format=%cn <%ce>"])).trim()).toBe("HomeStudio <homestudio@localhost>");
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("runs no git hook, not even one the repo has", async () => {
    const repo = path.join(path.dirname(root), "repo");
    await mkdir(repo);
    await git(repo, ["init", "-q", "-b", "main"]);
    const hook = path.join(repo, ".git", "hooks", "post-commit");
    await mkdir(path.dirname(hook), { recursive: true });
    await writeFile(hook, `#!/bin/sh\ntouch "${path.join(repo, "hook-ran")}"\n`);
    await chmod(hook, 0o755);
    await git(repo, ["commit", "-q", "--allow-empty", "-m", "A"]);
    expect(existsSync(path.join(repo, "hook-ran"))).toBe(false);
  });

  it("works on the repo it is given, not on one an exported GIT_DIR names", async () => {
    const repo = path.join(path.dirname(root), "repo");
    const other = path.join(path.dirname(root), "other");
    for (const dir of [repo, other]) {
      await mkdir(dir);
      await git(dir, ["init", "-q", "-b", "main"]);
    }
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, ".git");
    try {
      await git(repo, ["commit", "-q", "--allow-empty", "-m", "A"]);
    } finally {
      if (before === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = before;
    }
    expect((await git(repo, ["log", "--format=%s"])).trim()).toBe("A");
    await expect(git(other, ["rev-parse", "HEAD"])).rejects.toThrow();
  });

  it("waits 10 s for git by default", () => {
    expect(GIT_TIMEOUT_MS).toBe(10_000);
  });
});

describe("headCommit", () => {
  it("names the commit checked out, and null for a folder that isn't a repo", async () => {
    const repo = path.join(path.dirname(root), "repo");
    await mkdir(repo, { recursive: true });
    await git(repo, ["init", "-q", "-b", "main"]);
    await git(repo, ["commit", "-q", "--allow-empty", "-m", "A"]);
    expect(await headCommit(repo)).toMatch(/^[0-9a-f]{40}$/);
    expect(await headCommit(path.dirname(root))).toBeNull();
  });
});
