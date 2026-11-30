/**
 * @file The inspect report's per-group count under the eval arm's always-on
 * anchor (ADR 0053): the count includes one inventory call per partitioned
 * collection group, the report self-parses against the SAME versioned
 * contract, and a schema with no partitioned collection counts as before.
 */
import { expect, test } from "vitest";

import { CONTRACT_VERSION, SchemaInspectReportSchema, inspectSchema } from "./index.js";

/** A schema with one collection wide enough to partition under the test's cap. */
const document = {
  type: "object",
  description: "A service visit noted in the field.",
  properties: {
    upgrades: {
      type: "array",
      description: "The upgrade measures the visit covers.",
      items: {
        type: "object",
        properties: {
          measure: {
            type: "string",
            description: "The measure named in the note.",
            nullable: true,
          },
          cost: { type: "number", description: "The measure's cost.", nullable: true },
          crew: { type: "string", description: "The crew that did the work.", nullable: true },
          hours: { type: "number", description: "The hours the work took.", nullable: true },
        },
        required: ["measure", "cost", "crew", "hours"],
      },
    },
    site: {
      type: "object",
      description: "The site the visit happened at.",
      properties: {
        siteName: { type: "string", description: "The site's name.", nullable: true },
      },
      required: ["siteName"],
    },
  },
  required: ["upgrades", "site"],
};

/** The union cap that partitions the fixture's four-leaf collection into two pieces. */
const CAPS = { maxNullableUnionsPerGroup: 4 };

test("the per-group count includes one inventory call per partitioned collection group", () => {
  const report = inspectSchema(document, CAPS);
  // Two batched fills plus the one inventory call, plus the singleton's call.
  expect(report.calls?.perGroup).toBe(4);
  // The consensus count IS the call-shape-selected per-group count, so it
  // reads the same anchored arithmetic.
  expect(report.calls?.consensusPerCandidate).toBe(4);
});

test("a schema with no partitioned collection counts as before", () => {
  const report = inspectSchema(document, {});
  // No cap: the collection fits one piece, nothing anchors, no inventory call.
  expect(report.calls?.perGroup).toBe(2);
});

test("the report self-parses against the unchanged versioned contract", () => {
  const report = inspectSchema(document, CAPS);
  expect(report.contractVersion).toBe(CONTRACT_VERSION);
  const parsed = SchemaInspectReportSchema.safeParse(report);
  expect(parsed.success).toBe(true);
});
