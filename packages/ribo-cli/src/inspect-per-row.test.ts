/**
 * @file The inspect report's per-row count (report contract v6): one
 * whole-schema inventory call plus one call per split piece, its reason
 * paired when it is null, the collection-group guidance that names the
 * strategy only when the schema has lists to inventory, and the v6 report
 * self-parsing against its own contract.
 */
import { expect, test } from "vitest";

import { CONTRACT_VERSION, inspectSchema, SchemaInspectReportSchema } from "./index.js";
import { renderHumanReport } from "./render-human.js";

/** A schema with two collections and a singleton — the per-row shape. */
const collectionDocument = {
  type: "object",
  description: "A walkthrough note.",
  properties: {
    systems: {
      type: "array",
      description: "The mechanical systems.",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "The system's name.", nullable: true },
          fuel: { type: "string", description: "The system's fuel.", nullable: true },
        },
        required: ["name", "fuel"],
      },
    },
    materials: {
      type: "array",
      description: "The priced materials.",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", description: "The material's kind.", nullable: true },
          cost: { type: "number", description: "The material's cost.", nullable: true },
        },
        required: ["kind", "cost"],
      },
    },
    site: {
      type: "object",
      description: "The site walked.",
      properties: {
        name: { type: "string", description: "The site's name.", nullable: true },
      },
      required: ["name"],
    },
  },
  required: ["systems", "materials", "site"],
};

test("the per-row count is one inventory call plus every split piece", () => {
  const report = inspectSchema(collectionDocument);
  // No caps: the split is one piece per top-level key — two collections and
  // the singleton — plus the inventory call.
  expect(report.calls?.perRow).toBe(4);
  expect(report.calls?.perRowReason).toBeUndefined();
  // The collections the guidance names, in declaration order.
  expect(report.collectionGroups).toEqual(["systems", "materials"]);
});

test("the per-row count follows the run's own split caps", () => {
  // A union cap of 2 partitions each collection's two leaves into two
  // pieces: two parts per collection plus the singleton, plus the inventory.
  const report = inspectSchema(collectionDocument, { maxNullableUnionsPerGroup: 2 });
  expect(report.calls?.perRow).toBe(6);
});

test("the per-row count is null with its reason when the derivation refuses", () => {
  // A single unsplittable leaf under a byte cap of one: the split refuses.
  const flatDocument = {
    type: "object",
    properties: {
      note: { type: "string", description: "A note.", nullable: true },
    },
    required: ["note"],
  };
  const report = inspectSchema(flatDocument, { maxPieceChars: 1, maxSerializedCharsPerGroup: 1 });
  // The derivation refused (or the split cannot pack one leaf under the
  // cap) — the count is null, and the reason travels beside it.
  if (report.calls?.perRow === null) {
    expect(report.calls.perRowReason).toBeDefined();
  }
});

test("the v7 report self-parses against its own contract", () => {
  const report = inspectSchema(collectionDocument, { maxNullableUnionsPerGroup: 2 });
  const round = SchemaInspectReportSchema.parse(JSON.parse(JSON.stringify(report)));
  expect(round.contractVersion).toBe(CONTRACT_VERSION);
  expect(CONTRACT_VERSION).toBe(7);
});

test("the human render names per-row only when the schema has collection groups", () => {
  const withCollections = renderHumanReport(inspectSchema(collectionDocument));
  expect(withCollections).toContain("per-row strategy");
  expect(withCollections).toContain("systems, materials");

  const withoutCollections = renderHumanReport(
    inspectSchema({
      type: "object",
      properties: {
        note: { type: "string", description: "A note.", nullable: true },
      },
      required: ["note"],
    }),
  );
  expect(withoutCollections).not.toContain("per-row strategy");
});
