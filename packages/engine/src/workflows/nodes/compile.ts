import type { Inputs, Ref, StepDef } from "../nodes";
import { port, schema } from "./shared";

/** The composition a compile is making, by the inputs its item was given. */
const compiling = new WeakMap<Inputs, string>();

const compile: StepDef = {
  id: "compile",
  name: "Join in order",
  summary: "Joins several compositions into one, one after another.",
  stage: "export",
  version: "1.0.0",
  about: "Joins several compositions into one, one after another. Makes one new composition of several, in order: each plays by reference as a scene. Several wires, or one value from each branch of a fan-out, collect into it; a branch that failed is left out and said so.",
  takes: [port("compositions", "composition", "The compositions to put one after another.", true)],
  makes: [port("composition", "composition", "The new composition, named `compile-<the first>`.")],
  params: schema({}),
  lane: "instant",
  tool: "add_composition_scene",
  // A new composition every run: never reused (like wrap).
  cache: false,
  family: "make",
  // The work is `before`'s (a composition made, then a scene added per input), so the tool itself is not called.
  args: (inputs) => {
    const first = ([] as Ref[]).concat(inputs.compositions ?? [])[0];
    if (!first) throw new Error("Nothing to compile.");
    compiling.set(inputs, `compile-${first.id}`);
    return null;
  },
  before: async (inputs, _params, call) => {
    const base = compiling.get(inputs)!;
    // ponytail: the new composition is 1920x1080, whatever the compositions are.
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      try {
        await call("create_composition", { name, shots: [], width: 1920, height: 1080 });
        compiling.set(inputs, name);
        break;
      } catch (error) {
        if (n >= 50 || !/answered 409\b/.test(error instanceof Error ? error.message : String(error))) throw error;
      }
    }
    for (const c of ([] as Ref[]).concat(inputs.compositions!)) await call("add_composition_scene", { name: compiling.get(inputs), composition: c.id });
  },
  outputs: (_answer, inputs) => ({ composition: { kind: "composition", id: compiling.get(inputs)! } }),
};

export default compile;
