/**
 * @file The collection row descriptions: what one row of each list is, stated
 * on the array's items — and read by every model-facing surface. The suite
 * pins the chain end to end over stub-free, model-free construction only:
 * derivation, projection, partitioning and the prompt-mode guidance block all
 * carry the items description, so the proposer and every extraction strategy
 * argue from the same row rule.
 */
import { z } from "zod";
import { describe, expect, test } from "vitest";

import { enveloped } from "../provenance/enveloped.js";
import { buildMessages } from "./extraction-common.js";
import type { ExtractionTarget } from "./extractor.js";
import { renderFieldGuidance, withFieldGuidance } from "./field-guidance.js";
import { deriveExtractionShape } from "./shape/shape-operations.js";
import { splitExtractionSchema } from "./schema/split-schema.js";
import { projectTarget } from "./project-target.js";
import { walkCollectionRows } from "./shape/collection-inventory.js";
import { toJsonSchemaForWire } from "./schema/wire-schema.js";

const ROW_RULE =
  "One row per installed measure. Totals, subtotals and component lines that belong to another row are never rows.";
const ARRAY_DESC = "The measures the document covers.";
const NESTED_ROW_RULE = "One row per component of its measure.";

const patch = z
  .object({
    upgrades: z
      .array(
        z
          .object({
            measure: z.string(),
            cost: z.number(),
            components: z.array(z.object({ kind: z.string() }).describe(NESTED_ROW_RULE)),
          })
          .describe(ROW_RULE),
      )
      .describe(ARRAY_DESC),
    site: z.object({ name: z.string() }),
  })
  .strict();

/** Read a JSON Schema node's properties map, as plain unknown records. */
type SchemaNode = Record<string, unknown>;

const asNode = (value: unknown): SchemaNode =>
  typeof value === "object" && value !== null ? (value as SchemaNode) : {};

const propertiesOf = (node: unknown): Record<string, SchemaNode> =>
  Object.fromEntries(
    Object.entries(asNode(node)["properties"] ?? {}).map(([key, value]) => [key, asNode(value)]),
  );

const itemsOf = (node: SchemaNode): SchemaNode => asNode(node["items"]);

describe("enveloped()", () => {
  test("preserves the array's and the items' descriptions", () => {
    const json = z.toJSONSchema(enveloped(patch), { target: "draft-2020-12" });
    const upgrades = propertiesOf(json)["upgrades"]!;
    expect(upgrades["description"]).toBe(ARRAY_DESC);
    expect(itemsOf(upgrades)["description"]).toBe(ROW_RULE);
    const components = propertiesOf(itemsOf(upgrades))["components"]!;
    expect(itemsOf(components)["description"]).toBe(NESTED_ROW_RULE);
  });
});

describe("deriveExtractionShape()", () => {
  test("preserves the row descriptions through the shape tree's rebuild", () => {
    const derived = deriveExtractionShape(patch);
    const json = z.toJSONSchema(derived.extractionSchema, { target: "draft-2020-12" });
    const upgrades = propertiesOf(json)["upgrades"]!;
    expect(upgrades["description"]).toBe(ARRAY_DESC);
    expect(itemsOf(upgrades)["description"]).toBe(ROW_RULE);
    const components = propertiesOf(itemsOf(upgrades))["components"]!;
    expect(itemsOf(components)["description"]).toBe(NESTED_ROW_RULE);
  });
});

describe("projectTarget()", () => {
  const target: ExtractionTarget<Record<string, unknown>> = {
    name: "row-rules",
    extractionSchema: enveloped(patch),
    instructions: "Extract.",
    examples: [],
  };

  test("a narrowed collection piece keeps the array's and the items' descriptions", () => {
    const projected = projectTarget(target, "upgrades", { leafKeys: ["measure", "cost"] });
    const json = z.toJSONSchema(projected.extractionSchema, { target: "draft-2020-12" });
    const upgrades = propertiesOf(json)["upgrades"]!;
    expect(upgrades["description"]).toBe(ARRAY_DESC);
    expect(itemsOf(upgrades)["description"]).toBe(ROW_RULE);
  });

  test("a singleton projection keeps the items description", () => {
    const projected = projectTarget(target, "upgrades", { singleton: true });
    const json = z.toJSONSchema(projected.extractionSchema, { target: "draft-2020-12" });
    expect(propertiesOf(json)["upgrades"]!["description"]).toBe(ROW_RULE);
  });
});

describe("splitExtractionSchema()", () => {
  test("every partitioned piece keeps the array's and the items' descriptions", () => {
    const pieces = splitExtractionSchema(enveloped(patch), { maxNullableUnionsPerGroup: 2 });
    const upgradePieces = pieces.filter((piece) => piece.key === "upgrades");
    expect(upgradePieces.length).toBeGreaterThan(1);
    for (const piece of upgradePieces) {
      const json = z.toJSONSchema(piece.schema, { target: "draft-2020-12" });
      const upgrades = propertiesOf(json)["upgrades"]!;
      expect(upgrades["description"]).toBe(ARRAY_DESC);
      expect(itemsOf(upgrades)["description"]).toBe(ROW_RULE);
    }
  });
});

describe("walkCollectionRows()", () => {
  test("lists every collection with its items description, nested included", () => {
    const rows = walkCollectionRows(enveloped(patch));
    const byPath = new Map(rows.map((row) => [row.path, row.description]));
    expect(byPath.get("upgrades")).toBe(ROW_RULE);
    expect(byPath.get("upgrades.components")).toBe(NESTED_ROW_RULE);
  });

  test("a collection without an items description reports an undefined description", () => {
    const plain = enveloped(z.object({ rooms: z.array(z.object({ area: z.number() })) }).strict());
    const rows = walkCollectionRows(plain);
    expect(rows).toEqual([{ path: "rooms", description: undefined }]);
  });

  test("a scalar array is refused, the same refusal the derivation gives", () => {
    const scalar = z.object({ tags: z.array(z.string()) });
    expect(() => walkCollectionRows(scalar)).toThrow(/tags/);
  });
});

describe("prompt-mode guidance", () => {
  const schema = enveloped(patch);

  test("the guidance block carries a row section with each collection's items description", () => {
    const block = renderFieldGuidance(schema);
    expect(block).not.toBeNull();
    expect(block).toContain(ROW_RULE);
    expect(block).toContain("upgrades");
  });

  test("withFieldGuidance appends the row section after the instructions", () => {
    const text = withFieldGuidance("Extract the measures.", schema);
    expect(text.indexOf("Extract the measures.")).toBeLessThan(text.indexOf(ROW_RULE));
  });

  test("the wire schema in prompt mode strips the row description the prompt carries", () => {
    const stripped = toJsonSchemaForWire(schema, { keepDescriptions: false });
    expect(JSON.stringify(stripped)).not.toContain(ROW_RULE);
    const kept = toJsonSchemaForWire(schema, { keepDescriptions: true });
    expect(JSON.stringify(kept)).toContain(ROW_RULE);
  });

  test("buildMessages under prompt mode puts the row rule in the system message", () => {
    const target: ExtractionTarget<Record<string, unknown>> = {
      name: "row-rules",
      extractionSchema: schema,
      instructions: "Extract.",
      examples: [],
    };
    const [system] = buildMessages(target, "The transcript.", { fieldDescriptions: "prompt" });
    expect(system?.content).toContain(ROW_RULE);
  });
});
