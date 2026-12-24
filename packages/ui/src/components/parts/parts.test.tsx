// @vitest-environment jsdom
// The ten shared parts in a real DOM: each is drawn, and Tabs, Switch and Row are worked by keyboard.
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartsView } from "@/views/PartsView";
import { Button, Card, Cards, Field, Notice, Page, Progress, Row, Rows, Status, Switch, Tabs } from ".";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const draw = (ui: ReactNode) => act(async () => root.render(ui));
const one = <E extends HTMLElement = HTMLElement>(selector: string): E => {
  const found = host.querySelectorAll<E>(selector);
  expect(found, selector).toHaveLength(1);
  return found[0]!;
};
const focus = (el: HTMLElement) => act(async () => el.focus());
/** A quick tap of a key where the focus is: let go at once, before any timer of a part's has run. True when the browser may still do its own part. */
async function press(key: string): Promise<boolean> {
  let went = true;
  await act(async () => {
    went = document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
    await new Promise((r) => setTimeout(r, 5));
  });
  return went;
}

const PLACES = [{ id: "clips", label: "Clips", count: 12 }, { id: "exports", label: "Exports" }, { id: "footage", label: "Footage" }] as const;
type Place = (typeof PLACES)[number]["id"];

describe("each part", () => {
  it("Page: its title, its button and what is on it", async () => {
    await draw(<Page title="Friday Night" action={<Button look="main">Find clips</Button>}>Body</Page>);
    expect(one("h1").textContent).toBe("Friday Night");
    expect(one("button").textContent).toBe("Find clips");
    expect(host.textContent).toContain("Body");
  });

  it("Button: yellow only when asked, and its look on a link", async () => {
    await draw(<><Button>Rename</Button><Button look="main">Export</Button><Button look="bare" asChild><a href="#/x">Edit</a></Button></>);
    const [plain, main] = host.querySelectorAll("button");
    expect(plain!.className).not.toContain("bg-primary");
    expect(plain!.type).toBe("button");
    expect(main!.className).toContain("bg-primary");
    // cn() keeps the colour beside the size.
    expect(main!.className).toContain("text-primary-foreground");
    expect(main!.className).toContain("type-body");
    expect(main!.className).toContain("h-8");
    expect(one("a").className).toContain("h-8");
  });

  it("Status: a dot and a word, or the word it is given", async () => {
    await draw(<><Status is="needs-you" /><Status is="ready" /><Status is="exported">Exported today</Status><Status is="failed" /><Status is="quiet">Rejected</Status></>);
    const all = [...host.querySelectorAll("[data-status]")];
    expect(all.map((s) => s.textContent)).toEqual(["Needs you", "Ready", "Exported today", "Failed", "Rejected"]);
    expect(new Set(all.map((s) => s.firstElementChild!.className)).size).toBe(5);
  });

  it("Card: its picture, its length, its line, and one link for all of it", async () => {
    await draw(<Cards aria-label="Recordings"><Card title="set-2.mp4" picture="/p.jpg" time="0:42" href="#/r"><Status is="ready" /></Card></Cards>);
    expect(one("a").textContent).toBe("set-2.mp4");
    expect(one("img").getAttribute("src")).toBe("/p.jpg");
    expect(host.textContent).toContain("0:42");
    expect(host.textContent).toContain("Ready");
  });

  it("Field: its label names the control, its hint and then its error describe it", async () => {
    await draw(<Field label="Who is on stage" defaultValue="Ana" hint="With commas" />);
    const input = one<HTMLInputElement>("input");
    expect(input.labels![0]!.textContent).toBe("Who is on stage");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)!.textContent).toBe("With commas");
    await draw(<Field label="Who is on stage" error="Say who" hint="With commas">{(control) => <textarea {...control} />}</Field>);
    const area = one<HTMLTextAreaElement>("textarea");
    expect(area.labels![0]!.textContent).toBe("Who is on stage");
    expect(area.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(area.getAttribute("aria-describedby")!)!.textContent).toBe("Say who");
  });

  it("Progress: how far it is, held to 0 to 100, or that nobody knows", async () => {
    const bar = () => one("[role=progressbar]");
    await draw(<Progress label="Listening" value={62} />);
    expect(bar().getAttribute("aria-valuenow")).toBe("62");
    expect(document.getElementById(bar().getAttribute("aria-labelledby")!)!.textContent).toBe("Listening");
    await draw(<Progress label="Listening" value={130} />);
    expect(bar().getAttribute("aria-valuenow")).toBe("100");
    await draw(<Progress label="Listening" value={null} />);
    expect(bar().hasAttribute("aria-valuenow")).toBe(false);
  });

  it("Notice: what happened and the way on, an error read aloud", async () => {
    const again = vi.fn();
    await draw(<Notice error title="Exports couldn't load." action={<Button onClick={again}>Try again</Button>} />);
    expect(one("[role=alert]").textContent).toContain("Exports couldn't load.");
    await act(async () => one("button").click());
    expect(again).toHaveBeenCalledOnce();
  });

  it("the live page shows all ten", async () => {
    await draw(<PartsView />);
    expect([...host.querySelectorAll("section")].map((s) => s.getAttribute("aria-label"))).toEqual(["Page", "Tabs", "Switch", "Button", "Status", "Row", "Card", "Field", "Progress", "Notice"]);
  });
});

describe("by keyboard", () => {
  it("Tabs: the arrows, Home and End move and open the place", async () => {
    function Places() {
      const [at, setAt] = useState<Place>("clips");
      return <Tabs aria-label="Places" items={PLACES} value={at} onChange={setAt}>{`open: ${at}`}</Tabs>;
    }
    await draw(<Places />);
    const open = () => [one("[role=tab][aria-selected=true]").textContent, one("[role=tabpanel]").textContent];
    expect(open()).toEqual(["Clips12", "open: clips"]);
    await focus(one("[role=tab][aria-selected=true]"));
    await press("ArrowRight");
    expect(open()).toEqual(["Exports", "open: exports"]);
    expect(document.activeElement!.textContent).toBe("Exports");
    await press("End");
    expect(open()).toEqual(["Footage", "open: footage"]);
    await press("Home");
    await press("ArrowLeft");
    expect(open()).toEqual(["Footage", "open: footage"]);
  });

  it("Switch: the arrows move and choose, and one is always chosen", async () => {
    const chosen = vi.fn();
    function Filter() {
      const [at, setAt] = useState<Place>("clips");
      return <Switch aria-label="Show" items={PLACES} value={at} onChange={(id) => (chosen(id), setAt(id))} />;
    }
    await draw(<Filter />);
    const on = () => one("[role=radio][aria-checked=true]").textContent;
    expect(on()).toBe("Clips 12");
    await focus(one("[role=radio][aria-checked=true]"));
    await press("ArrowRight");
    expect(on()).toBe("Exports");
    await press("ArrowRight");
    expect(on()).toBe("Footage");
    await press("ArrowRight");
    expect(on()).toBe("Clips 12");
    await press("ArrowLeft");
    expect(on()).toBe("Footage");
    expect(document.activeElement!.textContent).toBe("Footage");
    expect(chosen.mock.calls.flat()).toEqual(["exports", "footage", "clips", "footage"]);
  });

  it("Row: Up, Down, Home and End move between rows, Enter is left to the row's own button or link, and its actions keep their keys", async () => {
    const pick = vi.fn();
    await draw(
      <Rows aria-label="Clips">
        <Row title="One" time="0:34" selected onSelect={() => pick("One")} />
        <Row title="Only text" />
        <Row title="Two" onSelect={() => pick("Two")} actions={<Button look="bare">Export</Button>} />
        <Row title="Three" href="#/three" />
      </Rows>,
    );
    const at = () => document.activeElement!.textContent;
    await focus(one("[aria-current=true]"));
    expect(at()).toBe("One0:34");
    await press("ArrowDown");
    expect(at()).toBe("Two");
    // The browser presses a focused button on Enter unless the key was refused; jsdom doesn't, so the click is made here.
    expect(document.activeElement!.tagName).toBe("BUTTON");
    expect(await press("Enter")).toBe(true);
    await act(async () => (document.activeElement as HTMLElement).click());
    expect(pick.mock.calls).toEqual([["Two"]]);
    await press("End");
    expect(at()).toBe("Three");
    expect((document.activeElement as HTMLAnchorElement).getAttribute("href")).toBe("#/three");
    await press("ArrowDown");
    expect(at()).toBe("Three");
    await press("Home");
    expect(at()).toBe("One0:34");
    const action = [...host.querySelectorAll("button")].find((b) => b.textContent === "Export")!;
    await focus(action);
    expect(await press("ArrowDown")).toBe(true);
    expect(at()).toBe("Export");
  });
});
