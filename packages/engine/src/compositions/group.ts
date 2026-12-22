import { rm } from "node:fs/promises";
import type { CompositionDetail, GroupScenes } from "@homestudio/contract/api";
import { isHolding, sceneOf } from "@homestudio/contract/scenes";
import { CompositionError, type CompositionFolders } from "./record";
import { holderFile, hostIn, syncHosts } from "./root";
import { freeSlot } from "./scenes";
import { holderRecord, resum, sceneIn, takenSlots } from "./tree";

/**
 * Group and Ungroup (scenes made of scenes): neighbouring scenes of one level made one scene that holds
 * them, and a holding scene's scenes lifted back into its place. Each is one change Undo takes back.
 */

/**
 * Neighbouring scenes of one level, in order, made one holding scene in their place: slot `group` (or the
 * next free), titled as asked, else the first scene's title and "…". An anchor holds only a top-level
 * scene's start, so the first scene's moves to the group's host and the others' are let go, saying so.
 */
export function groupScenes(io: CompositionFolders, name: string, request: GroupScenes): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const slots = request.slots;
    if (!Array.isArray(slots) || slots.length < 2) throw new CompositionError(400, "A group is two or more neighbouring scenes of one level, in their order.");
    if (request.title !== undefined && (typeof request.title !== "string" || request.title.length > 2000)) throw new CompositionError(400, "A group's title is text of at most 2000 characters.");
    const found = slots.map((s) => sceneIn(record, s, name));
    const first = found[0]!;
    if (found.some((f, i) => f.siblings !== first.siblings || f.index !== first.index + i)) {
      throw new CompositionError(400, `A group is neighbouring scenes of one level, in their order: ${first.siblings.map((s) => s.slot).join(", ")}.`);
    }
    const title = request.title?.trim() || `${sceneOf((await io.read(name)).shotsInOrder, first.scene.slot)?.copy.title ?? first.scene.slot}…`;
    const anchors = await Promise.all(slots.map(async (s) => (await hostIn(io, name, s))?.attributes["data-anchor"]));

    const slot = freeSlot("group", takenSlots(record, await io.around(name)));
    const held = first.siblings.splice(first.index, slots.length);
    first.siblings.splice(first.index, 0, holderRecord(slot, held, await io.ownSize(name)));
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    const host = await hostIn(io, name, slot);
    if (!host) throw new CompositionError(409, `"${name}" has no host for "${slot}".`);
    host.doc.setAttribute(host.id, "data-clip-title", title);
    if (anchors[0]) host.doc.setAttribute(host.id, "data-anchor", anchors[0]);
    await io.store.writeText(host.rel, host.doc.serialize());
    const letGo = slots.filter((s, i) => i > 0 && anchors[i]);
    return io.editRead(name, `Composition: ${name}, ${slots.join(", ")} grouped as ${slot}${letGo.length ? `, let go of ${letGo.map((s) => `${s}'s anchor`).join(" and ")}` : ""}`);
  });
}

/** A holding scene's scenes lifted into its place, in order, and its file gone. Its anchor, at the top level, goes to the first of them. A leaf answers 409. */
export function ungroupScene(io: CompositionFolders, name: string, slot: string): Promise<CompositionDetail> {
  return io.one(name, async () => {
    const record = await io.writable(name);
    const found = sceneIn(record, slot, name);
    if (!isHolding(found.scene)) throw new CompositionError(409, `${slot} holds no scenes to lift out: it plays its own.`);
    const lifted = found.scene.scenes;
    const anchor = found.path.length === 0 ? (await hostIn(io, name, slot))?.attributes["data-anchor"] : undefined;
    found.siblings.splice(found.index, 1, ...lifted);
    resum(record);
    await io.writeRecord(name, record);
    await syncHosts(io, name, record);
    await rm(io.store.path(io.rel(name, holderFile(slot))), { force: true });
    if (anchor && lifted[0]) {
      const host = await hostIn(io, name, lifted[0].slot);
      if (host) {
        host.doc.setAttribute(host.id, "data-anchor", anchor);
        await io.store.writeText(host.rel, host.doc.serialize());
      }
    }
    return io.editRead(name, `Composition: ${name}, ${slot} ungrouped into ${lifted.map((s) => s.slot).join(", ")}`);
  });
}
