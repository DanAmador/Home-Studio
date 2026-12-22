import type { CompositionDetail, VariableValue } from "./api";

/**
 * A formula (HomeStudio#125, map #118): what a composition is made of, saved under a name to use again. It is an
 * ordered set of applications of HyperFrames' registry's blocks and components, with the values they were given:
 * "my devlog opener" is the `title-card` block at the start with these words, `grain-overlay` on it, the `end-card`
 * block at the end. It belongs to the owner and not to one cut, so the store keeps it beside the compositions
 * (`formulas/<id>.json`) and a composition holds none.
 *
 * What it records is read out of a composition's own annotations (`data-block` and `data-components` on a scene's
 * root, `data-fit` on its host, `data-variable-values` on its host) and nothing is guessed from a scene's file, a
 * slot's name or a block's shape. It always carries the pieces, their order and their fit, and carries values only
 * where there are any: 147 of the registry's 210 blocks declare no variables at all, and no component's values can
 * be set from HomeStudio, so most applications carry none and none is padded with an empty record.
 *
 * There is no umbrella word over a block and a component: *module* is the producer module and *catalog* the
 * producer's catalog, so a thing from the registry is a block or a component.
 */
export interface Formula {
  /** Its name made a file name: lowercase letters, digits and single dashes, as the store keeps it and the routes name it. */
  id: string;
  /** The name the owner gave it, as written. */
  name: string;
  /** The composition it was read from, as it was called then; a note of where it came from, never a reference that has to resolve. */
  from: string;
  /** When it was saved, ISO. */
  savedAt: string;
  /** The applications in the order they are made: a block, then the components applied to its scene, in the order they were applied, then the next block. Never empty. */
  applications: FormulaApplication[];
}

export type FormulaApplication = FormulaBlock | FormulaComponent | FormulaOverlay;

/** A block put on the cut as a scene. */
export interface FormulaBlock {
  kind: "block";
  /** The registry's name for it, the one `hyperframes add` takes. */
  block: string;
  /** The second of the cut it starts at, and how many seconds it plays, in the cut it was read from. */
  at: number;
  seconds: number;
  /** How the scene fits a cut that is not its shape (`data-fit` on its host, HomeStudio#131); absent when it says none. */
  fit?: "whole" | "fill";
  /** One format's own fit by format id (`data-fit-<format id>`) as its host says the word, `none` among them, which means that format fits nothing; absent when none has its own. */
  fits?: Record<string, string>;
  /** The values it was given for the variables it declares (`data-variable-values`); absent for a block that declares none or was left on its defaults. */
  values?: Record<string, VariableValue>;
}

/**
 * A block of the registry mounted **over** a scene (HomeStudio#144, #146): a follow badge, a lower third, a
 * snowfall. It is not a block put on the cut, so it is not a `FormulaBlock` — a formula that replayed one as a
 * scene of its own would put a nine-second follow badge on black into the cut, which is the very thing #140
 * exists to stop. A tagged block the owner deliberately put on its own **is** a `FormulaBlock`, because that is
 * what the composition then says it is, and saving reads what the composition says; so "on its own" survives a
 * save and an apply without a word for it here.
 */
export interface FormulaOverlay {
  kind: "overlay";
  /** The registry's name for the block it plays. */
  block: string;
  /**
   * The scene it covers, named the way a component names the scene it was applied to: by the index in
   * `applications` of the block that made that scene, or, for a scene no block made, by the second it started
   * at in the cut this was read from and how long it played.
   */
  over: { application: number } | { at: number; seconds: number };
  /** Seconds **into that scene** it begins — not a second of the cut, so it survives the scene moving. */
  start: number;
  /** How long it plays there: its own length, or what was left of the scene if that was less. */
  seconds: number;
}

/** A component of the registry applied to a scene. */
export interface FormulaComponent {
  kind: "component";
  component: string;
  /**
   * The scene it was applied to. `application` is the index in `applications` of the block that made the scene,
   * which a formula can replay anywhere. A scene no block made has no such index, and is found by the second it
   * started at in the cut it was read from (`at`, and `seconds` for how long it played).
   */
  to: { application: number } | { at: number; seconds: number };
}

/** `POST /api/formulas`: the composition to read, and the name to save what it is made of under. */
export interface SaveFormula {
  /** The composition to read the blocks and components of. */
  composition: string;
  name: string;
  /** Save over a formula that has this name already; without it that is a 409, since a formula is not rewritten by a save made in passing. */
  replace?: boolean;
}

/** `GET /api/formulas`: every formula in the store, by name. */
export interface FormulaList {
  formulas: Formula[];
}

/**
 * `POST /api/compositions/:name/formulas/:id`: the formula applied to the composition (HomeStudio#126). What it
 * came to, application by application, in the formula's own order.
 *
 * **Applying twice leaves the composition as it was after the first time.** An application reconciles: it puts on
 * the cut what the composition does not say it is made of already and sets the values the formula names, and it
 * says so by the annotations (`data-block`, `data-components` on a scene's own root), never by the files or the
 * slots, which is what the annotations are for. So a second application of the same formula finds every block and
 * every component said already, writes nothing and answers `changed: false`, with no change on the composition's
 * history for Undo to take back.
 */
export interface AppliedFormula {
  /** The formula that was applied, by id and the name the owner gave it. */
  formula: { id: string; name: string };
  /** One entry per application of the formula, in its order: what that application came to on this composition. */
  steps: FormulaStep[];
  /** Whether anything was written at all. False is what a second application of the same formula answers. */
  changed: boolean;
  /** What HyperFrames' `add` installed into the composition's folder, as paths in it; empty where everything the formula names was installed already. */
  files: string[];
  /** The composition as it reads after, as every other change of one answers it. */
  composition: CompositionDetail;
}

/** What one of a formula's applications came to. A step that found what it names said already says none of the three. */
export interface FormulaStep {
  /** Its index in the formula's `applications`. */
  application: number;
  kind: "block" | "component" | "overlay";
  /** The block or component of HyperFrames' registry it names. */
  name: string;
  /** The scene it reached: the one it put on the cut, or the one the composition says it is made of already. Absent for a step that reached none. */
  slot?: string;
  /** The block was put on the cut now, as a scene of its own. */
  placed?: true;
  /** The component was applied to the scene now, its markup merged in. */
  applied?: true;
  /** The block was mounted over the scene now (HomeStudio#146); `slot` is then the host it went on and `over` the scene it covers. */
  mounted?: true;
  /** The scene an overlay covers, where it reached one: `slot` is the overlay's own host, which is not a scene. */
  over?: string;
  /** The variables whose values were written now, by id; absent where none was, the values being as the formula says them already or the formula carrying none. */
  values?: string[];
  /** Why the step did nothing it could not do here: the scene it names is not in this cut, or the component cannot be merged into a scene. The rest of the formula is applied regardless. */
  skipped?: string;
}
