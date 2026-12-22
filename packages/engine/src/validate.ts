import Ajv2020 from "ajv/dist/2020.js";
import schema from "@homestudio/contract/schema" with { type: "json" };

const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: false });
ajv.addSchema(schema);

export type Def =
  | "ShotManifest"
  | "DataTrack"
  | "DescribeResponse"
  | "CatalogResponse"
  | "CheckResponse"
  | "FilmOutcome"
  | "FilmProgress"
  | "StatusResponse"
  | "Experiment"
  | "ExperimentOfCases"
  | "ExperimentOfAxes";

const compiled = new Map<Def, ReturnType<typeof ajv.compile>>();

/** Validates against one definition of the contract's schema. Returns a short reason, or null when it fits. */
export function whyInvalid(def: Def, value: unknown): string | null {
  let validate = compiled.get(def);
  if (!validate) {
    validate = ajv.compile({ $ref: `${schema.$id}#/$defs/${def}` });
    compiled.set(def, validate);
  }
  if (validate(value)) return null;
  const e = validate.errors?.[0];
  return e ? `${e.instancePath || "/"} ${e.message ?? "is invalid"}`.trim() : "is invalid";
}
