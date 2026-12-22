import { describe, expect, it } from "vitest";
import { retimeEdit } from "./scene-retime";

const html = '<template id="inner">\n<div id="inner-root" data-composition-id="inner" data-duration="9">' +
  '<div data-hf-id="hf-a" class="clip" id="ss-hud" data-start="0" data-duration="9">HUD</div>' +
  '<div data-hf-id="hf-b" class="clip" id="ss-note" data-start="1.2" data-duration="2.4">Note</div>' +
  "</div>\n</template>";

describe("retimeEdit", () => {
  it("moves an element by writing its start, and nothing else of its tag", () => {
    const edit = retimeEdit(html, "ss-note", { start: 3.5 })!;
    expect(edit.find).toContain('id="ss-note"');
    expect(edit.replace).toContain('data-start="3.5"');
    expect(edit.replace).toContain('data-duration="2.4"');
    expect(edit.replace).toContain('data-hf-id="hf-b"');
  });

  it("writes a find that is in the file exactly once, as the route requires", () => {
    const edit = retimeEdit(html, "ss-note", { start: 3.5 })!;
    expect(html.split(edit.find).length - 1).toBe(1);
  });

  it("resizes by writing the duration and holding the start", () => {
    const edit = retimeEdit(html, "ss-hud", { duration: 4 })!;
    expect(edit.replace).toContain('data-start="0"');
    expect(edit.replace).toContain('data-duration="4"');
  });

  it("gives an element with no duration of its own one", () => {
    const none = '<div id="a" data-start="0">x</div>';
    expect(retimeEdit(none, "a", { duration: 2 })!.replace).toContain('data-duration="2"');
  });

  it("never writes a start before zero or a duration that never plays", () => {
    // ss-note starts at 1.2, so dragging it past the left edge is a real change, clamped to zero.
    expect(retimeEdit(html, "ss-note", { start: -5 })!.replace).toContain('data-start="0"');
    expect(retimeEdit(html, "ss-hud", { duration: 0 })!.replace).toContain('data-duration="0.05"');
  });

  it("is null for an element the scene doesn't have, so nothing is sent", () => {
    expect(retimeEdit(html, "nope", { start: 1 })).toBeNull();
  });

  it("changes nothing when the times it would write are the ones already there", () => {
    expect(retimeEdit(html, "ss-hud", { start: 0, duration: 9 })).toBeNull();
  });
});
