import { describe, expect, it } from "vitest";
import { SCOPE, scopeSheet } from "../../hf-studio-css";

/** HyperFrames Studio's stylesheet held to `.hf-studio` and Base UI's portals (ADR 0006). */
describe("the studio's stylesheet, scoped", () => {
  it("holds utilities and preflight to the scope, and puts root rules on it", () => {
    const out = scopeSheet(".flex{display:flex}*,:before{box-sizing:border-box}:root{--x:1}html,:host{line-height:1.5}");
    expect(out).toContain(`${SCOPE} .flex{display:flex}`);
    expect(out).toContain(`${SCOPE} *,${SCOPE} :before{box-sizing:border-box}`);
    expect(out).toContain(`${SCOPE}{--x:1}`);
    expect(out).toContain(`${SCOPE},${SCOPE}{line-height:1.5}`);
  });

  it("leaves keyframes as they are, and drops the page's background, margins and clipping from body", () => {
    const out = scopeSheet("@keyframes spin{from{rotate:0}to{rotate:1turn}}body{background:red;margin:0;color:white;overflow:hidden}");
    expect(out).toContain("@keyframes spin{from{rotate:0}to{rotate:1turn}}");
    expect(out).toContain(`${SCOPE}{color:white}`);
    expect(out).not.toContain("background");
    expect(out).not.toContain("overflow");
  });
});
