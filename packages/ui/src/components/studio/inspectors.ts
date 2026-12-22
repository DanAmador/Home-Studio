import type { FC } from "react";

/**
 * What the studio's right column shows, described once per kind of pick and chosen from a list, as the
 * timeline's lanes are (`registerLane`). Each entry says when it has the pick (`shows`) and draws it
 * (`Inspector`); the first in registration order that shows wins, so an entry registered earlier takes
 * precedence (a lane's own inspector, then a comment, an audio clip, a track, a camera key, a cue, a
 * scene). A plug-in's kind of pick brings its own entry with `registerInspector`. Pure: no React rendering here.
 */
export interface InspectorDef<C> {
  /** The kind of pick it inspects: "audio", "cue", "scene", or a plug-in's own. Unique: registering one again replaces it in place. */
  kind: string;
  /** Whether this entry has the pick in `ctx`. */
  shows: (ctx: C) => boolean;
  /** Draws it. */
  Inspector: FC<{ ctx: C }>;
}

/** Entries plugged in by name, kept in the order they came: one under a name already there replaces it where it stood. */
export class Registry<D> {
  private readonly defs: D[] = [];
  constructor(private readonly keyOf: (d: D) => string) {}

  /** Registers an entry at the end; one of the same name is replaced where it stood. */
  register(def: D): void {
    const i = this.defs.findIndex((d) => this.keyOf(d) === this.keyOf(def));
    if (i >= 0) this.defs[i] = def;
    else this.defs.push(def);
  }

  /** Takes the entry named `key` out. */
  unregister(key: string): void {
    const i = this.defs.findIndex((d) => this.keyOf(d) === key);
    if (i >= 0) this.defs.splice(i, 1);
  }

  /** The entries, in the order they came. */
  all(): readonly D[] {
    return this.defs;
  }
}

/** A list of inspectors keyed by their kind, in the order they're asked. */
export class InspectorList<C> extends Registry<InspectorDef<C>> {
  constructor() {
    super((d) => d.kind);
  }

  /** The entry that inspects what `ctx` has picked: the first that shows it; none when nothing is picked. */
  for(ctx: C): InspectorDef<C> | undefined {
    return this.all().find((d) => d.shows(ctx));
  }
}
