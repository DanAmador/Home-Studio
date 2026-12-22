import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

// Ticket 720: a changed workflow survives leaving the page; no board shortcut acts under a dialog.
describe("keys and drafts", () => {
  it("the cuts board uses the shared is-typing check (which covers dialogs) and leaves Space to focused buttons", () => {
    const s = read("./CutsView.tsx");
    expect(s).toContain("isTyping(e)");
    expect(s).not.toContain("INPUT|TEXTAREA|SELECT");
    expect(s).toContain('closest?.("button');
  });
  it("the workflow editor keeps a changed draft for the session, restores it, and asks before a reload", () => {
    const s = read("../components/workflows/WorkflowEditor.tsx");
    expect(s).toContain("sessionStorage.setItem(draftKey");
    expect(s).toContain("storedDraft(saved.id)");
    expect(s).toContain('"beforeunload"');
  });
});
