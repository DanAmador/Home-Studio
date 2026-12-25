// three.js as the one plain script a composition carries (`.hyper/three-gpu.js`, `threeScript` in bundle.ts): the WebGPU
// build and its shader language as the globals `THREE` and `TSL`, with the few of its add-ons a scene is made with.
// A plain script, since the player's document of a composition that holds another keeps no module script or import map.
// three ships no types and this file only passes it on, so its imports are left untyped.
// @ts-expect-error untyped
import * as gpu from "three/webgpu";
// @ts-expect-error untyped
import * as tsl from "three/tsl";
// @ts-expect-error untyped
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
// @ts-expect-error untyped
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
// @ts-expect-error untyped
import { FontLoader } from "three/addons/loaders/FontLoader.js";
// @ts-expect-error untyped
import { bloom } from "three/addons/tsl/display/BloomNode.js";

/**
 * three draws a pass (`TSL.pass`, bloom) again only in a new browser animation frame, and a film being rendered may have none
 * between two of its frames: it showed its first picture throughout. Here every draw is a frame of its own. `_nodes` is
 * three's own, so look again when its version changes (`three-render.test.ts` fails if it no longer works).
 */
class RenderPipeline extends gpu.RenderPipeline {
  declare renderer: { _nodes?: { nodeFrame: { update(): void } } };
  render(): void {
    this.renderer._nodes?.nodeFrame.update();
    super.render();
  }
}

Object.assign(globalThis, { THREE: { ...gpu, RenderPipeline, RoundedBoxGeometry, TextGeometry, FontLoader }, TSL: { ...tsl, bloom } });
