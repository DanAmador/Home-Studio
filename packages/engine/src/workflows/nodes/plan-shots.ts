import type { StepDef } from "../nodes";
import { cutSpan } from "./cut-span";
import { COMPOSITION_OR_CUT, actsOn, given, messageOf, passOn, port, schema, subject } from "./shared";

const planShotsNode: StepDef = {
  id: "plan-shots",
  name: "Plan shots",
  summary: "Plans close-ups and two-shots from who speaks and reacts.",
  stage: "dress",
  shows: "shots",
  version: "1.2.0",
  about:
    "Plans close-ups and two-shots from who speaks and reacts. Plans the camera's shots like an editor (441), from each person's box over the stretch, who speaks (the speakers linked to the people) and the reactions the audio events heard: a turn of `turn` seconds or more is a single on whoever takes it; a shorter line from someone not in shot, or a line over someone else's, is a two-shot of them and the one in shot, held `after` seconds past it, then back; turns all under `hold` seconds traded back to back are one two-shot; a reaction right after a line keeps the shot; someone cut by the picture's edge is shown with everyone; no shot is shorter than `least` seconds. The list is the recording's `shots` track, visible and editable like any track; Follow speakers turns it into camera keys. For a cut, over its range of its source. With nobody to follow it passes through unchanged.",
  takes: COMPOSITION_OR_CUT("plan the shots of"),
  makes: [port("composition", "composition", "The same composition, its recording's shots planned."), port("cut", "cut", "The same cut, its source's shots planned over its range.")],
  params: schema({
    turn: { type: "number", minimum: 0, maximum: 30, default: 2, description: "A line this many seconds or longer is a turn, a single on whoever says it." },
    after: { type: "number", minimum: 0, maximum: 30, default: 1.5, description: "Seconds a two-shot for a short line holds past its end." },
    least: { type: "number", minimum: 0, maximum: 30, default: 1.2, description: "The shortest shot: the camera never moves again sooner." },
    hold: { type: "number", minimum: 0, maximum: 60, default: 3, description: "Turns all shorter than this, traded back to back, are one two-shot." },
    links: { type: "object", additionalProperties: { type: "string" }, description: "The picture's person (a people track region, P1) each speaker of the composition's voice is, { S4: P1 }: the voice clip's speakers are then the lines. Left out, the recording's own speakers as they are linked." },
  }),
  lane: "instant",
  tool: "plan_shots",
  cache: false,
  family: "shape",
  needs: { tracks: ["people", "speaking"], without: "Nobody to follow: passes through" },
  args: () => null,
  // Given the cut's id, it leaves alone what a cut the owner approved plays (785).
  // Its work is done before (as the format step's): nobody to follow is done, not a failure.
  before: async (inputs, params, call) => {
    const it = subject(inputs);
    const span = it.kind === "cut" ? { ...(await cutSpan(it, call)), id: it.id } : {};
    await call("plan_shots", { name: actsOn(inputs), ...span, ...given(params, ["turn", "after", "least", "hold", "links"]) }).catch((error: unknown) => {
      if (!/Nobody to follow/.test(messageOf(error))) throw error;
    });
  },
  outputs: (_answer, inputs) => passOn(inputs),
};

export default planShotsNode;
