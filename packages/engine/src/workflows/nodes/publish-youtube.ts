import type { Inputs, Ref, StepDef } from "../nodes";
import type { SentToYouTube } from "@homestudio/contract/api";


import { approvedCut, one, port, schema, text } from "./shared";

/** The renders of the approved composition, by format, from what Render made: one of another composition is a wiring mistake, not something to send. */
function rendersOf(inputs: Inputs, name: string): { format: string; render: string }[] {
  const renders = ([] as Ref[]).concat(inputs.render ?? []);
  const own = renders.filter((r) => r.data?.composition === name && typeof r.data?.format === "string");
  if (own.length === 0) throw new Error(`No render of "${name}" came in to send: wire Render's renders of the same approved composition.`);
  return own.map((r) => ({ format: r.data!.format as string, render: r.id }));
}

const PUBLISH_YOUTUBE_VERSION = "1.1.0";

/**
 * Publish to YouTube (gig-stress-test 354): the first node that acts on a connector. It takes `approved`, which only Review
 * makes, so it can't be wired without the owner's yes, and the renders Render made of that composition. Its tool is the
 * studio's own Send (`send_to_youtube`), so the checks are the same: nothing goes up until every format passes, and a take
 * already sent is refused. A restart never sends it again (`connector`, conductor.ts `pickUp`).
 */
const publishYouTube: StepDef = {
  id: "publish-youtube",
  name: "Publish to YouTube",
  summary: "Uploads the approved video to your YouTube channel.",
  stage: "export",
  version: PUBLISH_YOUTUBE_VERSION,
  about: "Uploads the approved video to your YouTube channel. Puts an approved composition's renders on the owner's YouTube channel, one video per format, with its delivery's title, description and tags (its own title and about where the delivery says none). Private unless said; a publish time schedules it. It can't be taken back here, and a restart never sends it twice.",
  takes: [port("approved", "approved", "The composition the owner approved."), port("render", "render", "Its renders, one video each.", true)],
  makes: [port("sent", "render", "Each render sent, with its video's id, link and privacy, and what sent it.", true)],
  params: schema({
    privacy: { enum: ["private", "unlisted", "public"], default: "private", description: "Who may see it. A project Google hasn't audited has every upload private whatever is asked." },
    publish_at: { type: "string", description: "When YouTube makes it public (ISO time, to come, 2026-11-08T18:00:00Z); it goes up private until then." },
  }),
  lane: "instant",
  tool: "send_to_youtube",
  cache: false,
  family: "out",
  connector: "youtube",
  args: (inputs, params, at) => {
    const name = one(inputs, "approved").id;
    // A range is sent from its source's renders (a range's render is kept under its source), with its own name as the title.
    // The range already cleared Review's approval gate, so confirm sending that part of the cut (354).
    const isRange = Boolean(approvedCut(inputs));
    const title = isRange ? text(one(inputs, "approved").data?.name) : undefined;
    return {
      name,
      renders: rendersOf(inputs, name),
      ...(title ? { title } : {}),
      ...(isRange ? { confirm: true } : {}),
      privacy: text(params.privacy) ?? "private",
      ...(text(params.publish_at) ? { publishAt: params.publish_at } : {}),
      ...(at ? { run: at.run, item: at.item, node: `publish-youtube@${PUBLISH_YOUTUBE_VERSION}` } : {}),
    };
  },
  outputs: (answer) => {
    const { sent, privacy } = answer as SentToYouTube;
    // What made it stays with it: the run, item, node and connector the record says, and what YouTube made its privacy.
    return { sent: sent.map((v): Ref => ({ kind: "render", id: v.render, data: { ...v, privacyMade: privacy[v.format] ?? null } })) };
  },
};

export default publishYouTube;
