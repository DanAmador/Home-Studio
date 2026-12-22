import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

// Static stand-in for an automated accessibility check (no browser or axe in this package):
// every button, link and button-like element in components/ and views/ must carry a name, and a literal name is at most six words.
const ROOT = join(__dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });

const attr = (el: ts.JsxOpeningLikeElement, name: string) =>
  el.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
const hasSpread = (el: ts.JsxOpeningLikeElement) => el.attributes.properties.some(ts.isJsxSpreadAttribute);

/** The words a name or tooltip will say, at most: a ${placeholder} counts as one word, a choice as its longer side; null when it can't be known. */
function words(e: ts.Expression): number | null {
  if (ts.isParenthesizedExpression(e)) return words(e.expression);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text.trim() ? e.text.trim().split(/\s+/).length : 0;
  if (ts.isTemplateExpression(e)) {
    const text = [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join(" ").trim();
    const inner: number[] = e.templateSpans.map((s) => (ts.isConditionalExpression(s.expression) ? 0 : 1));
    const base = text ? text.split(/\s+/).length : 0;
    const nested = e.templateSpans.reduce((n, s) => n + (ts.isConditionalExpression(s.expression) ? (words(s.expression) ?? 1) : 0), 0);
    return base + inner.reduce((a, b) => a + b, 0) + nested;
  }
  if (ts.isConditionalExpression(e)) {
    const w = [words(e.whenTrue), words(e.whenFalse)].filter((n): n is number => n !== null);
    return w.length ? Math.max(...w) : null;
  }
  return null;
}

function literalText(a: ts.JsxAttribute): string {
  const i = a.initializer;
  if (i && ts.isStringLiteral(i)) return i.text;
  if (i && ts.isJsxExpression(i) && i.expression && ts.isStringLiteral(i.expression)) return i.expression.text;
  return "";
}

function literal(a: ts.JsxAttribute): number | null {
  const i = a.initializer;
  if (!i) return null;
  if (ts.isStringLiteral(i)) return words(i);
  if (ts.isJsxExpression(i) && i.expression) return words(i.expression);
  return null;
}

/** An expression that can only come out as an icon (or nothing): {busy ? <Spinner /> : <Send />}, {open && <X />}. */
function iconOnly(e: ts.Expression, icons: Set<string>): boolean {
  if (ts.isParenthesizedExpression(e)) return iconOnly(e.expression, icons);
  if (ts.isConditionalExpression(e)) return iconOnly(e.whenTrue, icons) && iconOnly(e.whenFalse, icons);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return iconOnly(e.right, icons);
  if (e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (ts.isJsxSelfClosingElement(e)) return icons.has(e.tagName.getText());
  if (ts.isJsxElement(e)) return icons.has(e.openingElement.tagName.getText());
  return false;
}

function hasContent(n: ts.Node, icons: Set<string>): boolean {
  if (ts.isJsxText(n)) return n.text.trim().length > 0;
  if (ts.isJsxExpression(n)) return !!n.expression && !iconOnly(n.expression, icons);
  if (ts.isJsxSelfClosingElement(n)) {
    const t = n.tagName.getText();
    if (icons.has(t)) return false;
    if (t === "img") return !!attr(n, "alt");
    return !!(attr(n, "aria-label") || attr(n, "title")) || !/^[A-Z]/.test(t) ? !!(attr(n, "aria-label") || attr(n, "title")) : true;
  }
  if (ts.isJsxElement(n)) {
    if (icons.has(n.openingElement.tagName.getText())) return false;
    return n.children.some((c) => hasContent(c, icons));
  }
  if (ts.isJsxFragment(n)) return n.children.some((c) => hasContent(c, icons));
  return false;
}

function audit() {
  const unnamed: string[] = [];
  const long: string[] = [];
  for (const file of [...files(join(ROOT, "components")), ...files(join(ROOT, "views"))]) {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const icons = new Set<string>();
    sf.forEachChild((s) => {
      if (ts.isImportDeclaration(s) && (s.moduleSpecifier as ts.StringLiteral).text === "lucide-react") {
        const nb = s.importClause?.namedBindings;
        if (nb && ts.isNamedImports(nb)) nb.elements.forEach((e) => icons.add(e.name.text));
      }
    });
    const visit = (n: ts.Node) => {
      let opening: ts.JsxOpeningLikeElement | null = null;
      let children: readonly ts.Node[] = [];
      if (ts.isJsxElement(n)) { opening = n.openingElement; children = n.children; }
      else if (ts.isJsxSelfClosingElement(n)) opening = n;
      const roled = opening && attr(opening, "role") !== undefined && /^(button|switch|checkbox|radio|tab|menuitem)/.test(literalText(attr(opening, "role")!));
      if (opening && (/^(button|Button|a|Switch)$/.test(opening.tagName.getText()) || roled)) {
        const where = `${file.slice(ROOT.length + 1)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
        const aria = attr(opening, "aria-label");
        const title = attr(opening, "title");
        const hasText = children.some((c) => hasContent(c, icons));
        const named = !!aria || !!attr(opening, "aria-labelledby") || hasText || attr(opening, "asChild") !== undefined || (opening.tagName.getText() === "Switch" && !!attr(opening, "id")) || ts.isJsxSelfClosingElement(n) && hasSpread(opening);
        // an icon-only button needs an aria-label; a title alone is a tooltip, not a name
        if (!named) unnamed.push(where);
        for (const a of [aria, title]) {
          const n = a && literal(a);
          if (n && n > (a === aria ? 6 : 12)) long.push(`${where} ${a.name.getText()} ~${n} words: ${a.initializer?.getText().slice(0, 400)}`);
        }
      }
      n.forEachChild(visit);
    };
    visit(sf);
  }
  return { unnamed, long };
}

describe("button names", () => {
  const { unnamed, long } = audit();
  it("every button has a name", () => expect(unnamed).toEqual([]));
  it("no button name is longer than six words, no tooltip longer than twelve", () => expect(long).toEqual([]));
});
