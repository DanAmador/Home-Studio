import type { CameraAction } from "@homestudio/contract";
import type { WebRecipe } from "@homestudio/contract/browser";
import { ACTION_TYPE, play, POINT_TYPE, type Action, type FilmCamera } from "@homestudio/adapter-browser/performance";
import provider from "./provider";

/** A recipe whose clip has a camera track beside its schedule of the provider's verbs: the camera actions are filmed by holding the frames of their move (the steps page has no view), saying what they look at. */
const filmView: FilmCamera = async (camera, action) => {
  await camera.hold(action.move ?? 12);
};
filmView.words = (action) => (action.who ? `Look at ${action.who}` : "Turn the view");

export default {
  about: "Provider verbs and camera actions on the steps page.",
  parameters: [
    { name: "schedule", type: { kind: "values", name: "webAction" }, default: [] },
    { name: "camera", type: { kind: "values", name: "cameraAction" }, role: "view", default: [] },
  ],
  valueTypes: [
    ACTION_TYPE,
    POINT_TYPE,
    {
      name: "cameraAction",
      about: "view: looks at who, over move frames.",
      fields: [
        { name: "t", type: { kind: "number", min: 0, unit: "s" }, required: true, role: "moment" },
        { name: "do", type: { kind: "choice", options: [{ id: "view" }] }, required: true },
        { name: "who", type: { kind: "text" } },
        { name: "move", type: { kind: "integer", min: 0 } },
      ],
    },
  ],
  async stage(page, context) {
    await context.open!(page);
  },
  film: (camera, { params, fixture }) =>
    play(camera, { name: "viewed", schedule: [] }, provider, params.schedule as Action[], { fixture, track: params.camera as CameraAction[], filmCamera: filmView }),
} satisfies WebRecipe<Record<string, unknown>>;
