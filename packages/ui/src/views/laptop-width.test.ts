import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

// Ticket 605: no layout in a view or the workflow editor forces a sideways scroll or a squeezed graph at 1024 and 1280 px.
describe("laptop width", () => {
  it("the exports table has no minimum width and drops its least useful columns first", () => {
    const s = read("./ExportsView.tsx");
    expect(s).not.toContain("min-w-[40rem]");
    expect(s).not.toContain('"overflow-x-auto"');
    for (const w of ["max-lg:hidden", "max-xl:hidden", "max-2xl:hidden"]) expect(s).toContain(w);
  });
  it("the workflow side lists are drawers under 1200 px, beside the graph from 1200", () => {
    const s = read("../components/workflows/WorkflowEditor.tsx");
    expect(s).toContain("min-[1200px]:hidden");
    expect(s).toContain("max-[1199px]:hidden");
    expect(s).not.toContain("max-md:hidden");
  });
  it("a Library folder row is its name first, its count written under it", () => {
    expect(read("./LibraryView.tsx")).toContain("title={f.name} sub={[count,");
  });
});
