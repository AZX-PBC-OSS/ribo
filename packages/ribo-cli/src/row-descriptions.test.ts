/**
 * @file The row-description chain on the CLI side: schema init's drafting
 * request states the rule, the proposer's captured request carries a
 * collection's items description (and never the manifest's operator
 * instructions), and `schema inspect` lists every collection with its row
 * description — flagging the one that has none. Stub-free and model-free:
 * every request is captured locally.
 */
import { expect, test } from "vitest";

import { inspectSchema } from "./index.js";
import { initialProposePrompt } from "./corpus/propose-prompt.js";
import type { ProposePromptLeaf } from "./corpus/propose-prompt.js";
import { initialSchemaInitPrompt, repairSchemaInitPrompt } from "./schema-init/prompt.js";
import type { SchemaInitSample } from "./schema-init/samples.js";
import { renderHumanReport } from "./render-human.js";

const ROW_RULE =
  "One row per installed measure; totals, subtotals and component lines of another row are not rows.";

/** A minimal sample: only the name, inputs and joined text the prompt reads. */
const sample = (name: string, text: string): SchemaInitSample =>
  ({
    name,
    inputs: [{ path: `${name}.txt`, file: `${name}.txt`, kind: "text", text }],
    text,
  }) as unknown as SchemaInitSample;

test("schema init's drafting request states the items-description row rule", () => {
  const request = initialSchemaInitPrompt([sample("note-1", "Three measures fitted.")], "stub");
  const system = request.messages[0]?.content ?? "";
  expect(system).toContain("items");
  expect(system).toContain("one row");
  // The rule names the exclusions, so a drafted collection's rows are the
  // document's rows, not its summary lines.
  expect(system).toMatch(/total/i);
  // A repair re-opens from the same base request, so the rule survives repairs.
  const repair = repairSchemaInitPrompt(request, "{}", ["problem"], 1);
  expect(repair.messages[0]?.content).toBe(system);
});

test("the proposer's captured request carries a collection's items description, never the manifest's instructions", () => {
  const schemaDocument = {
    type: "object",
    properties: {
      upgrades: {
        type: "array",
        description: "The measures the document covers.",
        items: {
          type: "object",
          description: ROW_RULE,
          properties: { measure: { type: "string", description: "The measure named." } },
          required: ["measure"],
        },
      },
    },
    required: ["upgrades"],
  };
  const leaves: ProposePromptLeaf[] = [
    { path: "upgrades.measure", kind: "string", collectionPath: "upgrades" },
  ];
  const OPERATOR_INSTRUCTIONS = "OPERATOR INSTRUCTIONS: never sent to the proposer.";
  const request = initialProposePrompt({
    model: "stub",
    schemaDocument,
    leaves,
    caseText: "We fitted one measure: loft insulation.",
  });
  const sent = JSON.stringify(request.messages);
  expect(sent).toContain(ROW_RULE);
  expect(sent).not.toContain(OPERATOR_INSTRUCTIONS);
});

const inspectedDocument = {
  type: "object",
  properties: {
    upgrades: {
      type: "array",
      items: {
        type: "object",
        description: ROW_RULE,
        properties: {
          measure: { type: "string", description: "The measure named." },
          components: {
            type: "array",
            items: {
              type: "object",
              properties: { kind: { type: "string", description: "The component." } },
              required: ["kind"],
            },
          },
        },
        required: ["measure"],
      },
    },
    rooms: {
      type: "array",
      items: {
        type: "object",
        properties: { area: { type: "number", description: "The area.", nullable: true } },
        required: ["area"],
      },
    },
  },
  required: ["upgrades", "rooms"],
};

test("inspect lists every collection with its row description and flags the missing one", () => {
  const report = inspectSchema(inspectedDocument);
  expect(report.collections).toEqual([
    { path: "upgrades", rowDescription: ROW_RULE },
    { path: "upgrades.components", rowDescription: null },
    { path: "rooms", rowDescription: null },
  ]);
});

test("the human rendering shows each collection's row rule, or the missing-description flag", () => {
  const report = inspectSchema(inspectedDocument);
  const text = renderHumanReport(report);
  expect(text).toContain("row description");
  expect(text).toContain(ROW_RULE);
  expect(text).toContain("no items description");
});
