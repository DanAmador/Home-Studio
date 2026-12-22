// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ask } from "./dialogs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => void (document.body.innerHTML = ""));

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === name)!;

async function asked() {
  const opener = document.body.appendChild(document.createElement("button"));
  opener.focus();
  let answer: boolean | undefined;
  void ask("Delete the take?", "Remove").then((a) => (answer = a));
  await settle();
  return { opener, answer: () => answer };
}

describe("the app's own question", () => {
  it("names what it does, takes the focus, and hands both answer and focus back", async () => {
    const q = await asked();
    expect(dialog()!.textContent).toContain("Delete the take?");
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    await act(async () => button("Remove").click());
    await settle();
    expect(q.answer()).toBe(true);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(q.opener);
  });

  it("asked from a menu, hands focus to the menu's button, not the item that goes", async () => {
    document.body.innerHTML = '<button id="more">More</button><div role="menu" aria-labelledby="more"><div role="menuitem" tabindex="0">Take out</div></div>';
    document.querySelector<HTMLElement>('[role="menuitem"]')!.focus();
    void ask("Delete the take?", "Remove");
    await settle();
    document.querySelector('[role="menu"]')!.remove();
    await act(async () => button("Cancel").click());
    await settle();
    expect(document.activeElement?.id).toBe("more");
  });

  it("says no on Escape", async () => {
    const q = await asked();
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await settle();
    expect(q.answer()).toBe(false);
    expect(dialog()).toBeNull();
  });
});
