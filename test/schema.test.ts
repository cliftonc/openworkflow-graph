import { SCHEMA_VERSION } from "../src/schema.js";
import { extractAll } from "./support.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = JSON.parse(
  readFileSync(
    new URL("../schema/openworkflow-graph.schema.json", import.meta.url),
    "utf8",
  ),
) as { properties: { schemaVersion: { const: number } } };

describe("JSON Schema", () => {
  it("matches the schema version in the types", () => {
    expect(schema.properties.schemaVersion.const).toBe(SCHEMA_VERSION);
  });

  it("validates the output for every fixture", () => {
    const validate = new Ajv2020({ allErrors: true }).compile(schema);
    const valid = validate(JSON.parse(JSON.stringify(extractAll())));
    expect(validate.errors ?? []).toEqual([]);
    expect(valid).toBe(true);
  });
});
