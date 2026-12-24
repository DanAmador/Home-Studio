import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

// The home-made versions left in each file (786): raw buttons, text sizes outside the five, tabs drawn by hand. one-look.json holds
// how many each file may still have; a file that grows fails, so pages only move towards the shared parts.
const REPO = join(__dirname, "../../../../..");
const BASELINE = join(__dirname, "one-look.json");
// shadcn's parts and the shared parts are where a raw button belongs.
const HOME = ["packages/ui/src/components/ui/", "packages/ui/src/components/parts/"];

const KINDS = ["buttons", "sizes", "tabs"] as const;
type Counts = Partial<Record<(typeof KINDS)[number], number>>;
type Report = Record<string, Counts>;

// text-[13px], text-[0.8rem], text-[clamp(…)], and Tailwind's sizes beside the five (text-xs, -sm and -base are 12, 14 and 16 px).
const OWN_SIZE = /(?<![\w-])text-(?:\[(?:length:)?(?:[\d.]+(?:px|r?em|pt|%|v[wh]|ch)|(?:clamp|calc|min|max)\()|(?:lg|[2-9]?xl)(?![\w-]))/g;

// Parsing is the slow part: a file with none of these words has nothing to count.
const WORTH_PARSING = /<button|text-(?:\[|lg|\d?xl)|fontSize|role=|radix-ui/;

function count(file: string, source: string): Counts {
  if (!WORTH_PARSING.test(source)) return {};
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const n = { buttons: 0, sizes: 0, tabs: 0 };
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === "button") n.buttons++;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) n.sizes += node.text.match(OWN_SIZE)?.length ?? 0;
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText();
      if (name === "role" && /^["'{\s]*tab["'}\s]*$/.test(node.initializer?.getText() ?? "")) n.tabs++;
      if (name === "style" && /\bfontSize\b/.test(node.getText())) n.sizes++;
    }
    if (ts.isImportDeclaration(node) && /radix-ui/.test(node.moduleSpecifier.getText()) && /\bTabs\b/.test(node.importClause?.getText() ?? "")) n.tabs++;
    node.forEachChild(visit);
  };
  visit(sf);
  return Object.fromEntries(KINDS.filter((k) => n[k]).map((k) => [k, n[k]]));
}

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === "node_modules" || f === "fixtures" ? [] : sources(p);
    return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });

function today(): Report {
  const plugins = join(REPO, "plugins");
  // plugins/private is a checkout's own, not the repo's.
  const screens = existsSync(plugins) ? readdirSync(plugins).filter((id) => id !== "private").map((id) => join(plugins, id, "ui")).filter(existsSync) : [];
  const report: Report = {};
  for (const path of [join(REPO, "packages/ui/src"), ...screens].flatMap(sources)) {
    const file = relative(REPO, path).split(sep).join("/");
    if (HOME.some((dir) => file.startsWith(dir))) continue;
    const counts = count(file, readFileSync(path, "utf8"));
    if (Object.keys(counts).length) report[file] = counts;
  }
  return report;
}

/** What grew, one line each; a file the baseline doesn't name may have none. */
const grown = (now: Report, before: Report): string[] =>
  Object.entries(now).flatMap(([file, counts]) => KINDS.filter((k) => (counts[k] ?? 0) > (before[file]?.[k] ?? 0)).map((k) => `${file}: ${k} ${before[file]?.[k] ?? 0} -> ${counts[k]}`));

/** The baseline with every count that fell lowered; none is ever raised. */
const lowered = (now: Report, before: Report): Report =>
  Object.fromEntries(
    Object.keys(before)
      .sort()
      .map((file) => [file, Object.fromEntries(KINDS.map((k) => [k, Math.min(now[file]?.[k] ?? 0, before[file]![k] ?? 0)] as const).filter(([, n]) => n))] as const)
      .filter(([, counts]) => Object.keys(counts).length),
  );

/** One line per file, so two branches that lower different files merge. */
const written = (r: Report) => `{\n${Object.entries(r).map(([f, c]) => `  ${JSON.stringify(f)}: ${JSON.stringify(c)}`).join(",\n")}\n}\n`;

describe("one look", () => {
  it("no file gains a raw button, a text size of its own or tabs of its own (use @/components/parts, see AGENTS.md)", () => {
    const now = today();
    const before = JSON.parse(readFileSync(BASELINE, "utf8")) as Report;
    if (process.env.UPDATE_ONE_LOOK) writeFileSync(BASELINE, written(lowered(now, before)));
    expect(grown(now, before)).toEqual([]);
  }, 60_000);

  it("the shared parts and their page use only the five text sizes", () => {
    const files = [...sources(__dirname), join(REPO, "packages/ui/src/views/PartsView.tsx")];
    expect(files.filter((f) => count(f, readFileSync(f, "utf8")).sizes)).toEqual([]);
  });

  it("sees a button, a size and a tab in code, and not in a comment or a text", () => {
    expect(count("a.tsx", `const A = () => <><button type="button" /><button>x</button></>;`)).toEqual({ buttons: 2 });
    expect(count("a.tsx", "const A = (b: string) => <p className={`text-[13px] ${b} md:text-2xl hover:text-[0.8rem]`} />;")).toEqual({ sizes: 3 });
    expect(count("a.tsx", `const A = () => <p className="text-[clamp(1rem,2vw,2rem)]" style={{ fontSize: 13 }} />;`)).toEqual({ sizes: 2 });
    expect(count("a.tsx", `const A = () => <i role="tab" />;`)).toEqual({ tabs: 1 });
    expect(count("a.tsx", `import { Tabs as T } from "radix-ui";`)).toEqual({ tabs: 1 });
    expect(count("a.tsx", `// <button> text-[13px]\nconst A = () => <p className="text-sm text-primary text-[var(--x)] text-[#fff] type-body">text-[13px]</p>;`)).toEqual({});
  });

  it("fails a file that grew, new files too, and lowers but never raises", () => {
    const before: Report = { "a.tsx": { buttons: 2, sizes: 1 }, "gone.tsx": { tabs: 1 } };
    expect(grown({ "a.tsx": { buttons: 3, sizes: 1 }, "new.tsx": { sizes: 1 } }, before)).toEqual(["a.tsx: buttons 2 -> 3", "new.tsx: sizes 0 -> 1"]);
    expect(grown({ "a.tsx": { buttons: 1 } }, before)).toEqual([]);
    expect(lowered({ "a.tsx": { buttons: 1, sizes: 4 }, "new.tsx": { sizes: 1 } }, before)).toEqual({ "a.tsx": { buttons: 1, sizes: 1 } });
  });
});
