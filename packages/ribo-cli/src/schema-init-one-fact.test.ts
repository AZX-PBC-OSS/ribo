import type { SchemaInitSample } from "./index.js";
import { expect, test } from "vitest";

import { initialSchemaInitPrompt, repairSchemaInitPrompt } from "./schema-init/prompt.js";

const sample = (name: string, text: string): SchemaInitSample => ({
  name,
  inputs: [
    {
      path: `/samples/${name}.txt`,
      file: `${name}.txt`,
      kind: "text",
      text,
      bytes: new TextEncoder().encode(text),
    },
  ],
  text,
});

const systemOf = (request: { messages: readonly { role: string; content: string }[] }): string =>
  request.messages.find((message) => message.role === "system")!.content;

test("the initial schema-init request carries the one-fact rule and the genuinely-prose freeText rule", () => {
  const request = initialSchemaInitPrompt([sample("notes", "indoor unit text")], "stub-model");
  const system = systemOf(request);
  expect(system).toContain("Each leaf holds one fact");
  expect(system).toContain("combines an identifier, a location, a quantity or a description");
  expect(system).toContain("indoor unit's model number");
  expect(system).toContain("the indoor unit's location");
  // freeText survives the refinement — and is now reserved for genuine prose.
  expect(system).toContain("freeText: true, meaning it is judged on presence only");
  expect(system).toContain("genuinely prose, never for a leaf combining facts");
});

test("the repair request keeps the one-fact and genuinely-prose freeText rules", () => {
  const base = initialSchemaInitPrompt([sample("notes", "indoor unit text")], "stub-model");
  const repair = repairSchemaInitPrompt(base, "{}", ["leaf X has no evidence"], 1);
  const system = systemOf(repair);
  expect(system).toContain("Each leaf holds one fact");
  expect(system).toContain("indoor unit's model number");
  expect(system).toContain("freeText: true, meaning it is judged on presence only");
  expect(system).toContain("genuinely prose, never for a leaf combining facts");
});

test("the prompt names evidence by sample name, never by its sample-N label", () => {
  const request = initialSchemaInitPrompt([sample("quote-1", "Quote date 2026-05-13")], "m");
  const system = systemOf(request);
  expect(system).toContain("source is the sample's name");
  expect(system).not.toContain('"source":"sample-');
});
