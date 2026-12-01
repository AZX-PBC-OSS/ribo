/**
 * @file The flat schema-init wire format (ADR 0060): a stub reply in the flat
 * format assembles to the same tree an equivalent nested declaration built,
 * every assembly problem is named into the repair loop, and the wire JSON
 * Schema is strict-compatible. No real model, no binary, no network.
 */

import type { ChatClient, ChatRequest } from "@azx/ribo-core";
import { expect, test } from "vitest";

import { initSchema } from "./index.js";
import type { SchemaInitSample } from "./index.js";
import { schemaInitFlatProposalJsonSchema } from "./schema-init/flat.js";
import { initialSchemaInitPrompt, repairSchemaInitPrompt } from "./schema-init/prompt.js";
import { validateSchemaInitProposal } from "./schema-init/validate.js";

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

const notes = sample("field-notes", "Address: 12 High Street\nStatus: active");
const roster = sample("roster", "Kitchen\nArea: 12.5 m²\nNext status: pending");

/** A stub reply in the flat wire format: a nested object, a collection with a nested object,
 *  enum and optional members — with the strict wire form's null-optional members. */
const flatReply = {
  groups: [
    { path: "", description: "A reviewable draft grounded in the named samples." },
    { path: "home", description: "Home identity and observed state." },
    { path: "rooms[]", description: "One observed room: a roster line; totals are not rows." },
  ],
  fields: [
    {
      path: "home.address",
      kind: "string",
      description: "Street address.",
      evidence: { source: "field-notes", quote: "12 High Street" },
      optional: null,
      format: null,
      freeText: null,
      enum: null,
    },
    {
      path: "rooms[].name",
      kind: "string",
      description: "Room name.",
      evidence: { source: "roster", quote: "Kitchen" },
      optional: null,
      format: null,
      freeText: null,
      enum: null,
    },
    {
      path: "rooms[].area",
      kind: "number",
      description: "Measured floor area.",
      evidence: { source: "roster", quote: "Area: 12.5 m²" },
      optional: true,
      format: null,
      freeText: null,
      enum: null,
    },
    {
      path: "home.status",
      kind: "string",
      description: "Observed workflow state.",
      evidence: { source: "field-notes", quote: "Status: active" },
      optional: true,
      format: null,
      freeText: null,
      enum: [
        { value: "active", evidence: { source: "field-notes", quote: "Status: active" } },
        { value: "pending", evidence: { source: "roster", quote: "Next status: pending" } },
      ],
    },
  ],
};

/** The declaration tree the equivalent nested declaration would have carried. */
const expectedTree = {
  root: {
    kind: "object",
    description: "A reviewable draft grounded in the named samples.",
    properties: [
      {
        name: "home",
        node: {
          kind: "object",
          description: "Home identity and observed state.",
          properties: [
            {
              name: "address",
              node: {
                kind: "string",
                description: "Street address.",
                evidence: { source: "field-notes", quote: "12 High Street" },
              },
            },
            {
              name: "status",
              node: {
                kind: "string",
                description: "Observed workflow state.",
                evidence: { source: "field-notes", quote: "Status: active" },
                optional: true,
                enum: [
                  { value: "active", evidence: { source: "field-notes", quote: "Status: active" } },
                  {
                    value: "pending",
                    evidence: { source: "roster", quote: "Next status: pending" },
                  },
                ],
              },
            },
          ],
        },
      },
      {
        name: "rooms",
        node: {
          kind: "collection",
          description: "One observed room: a roster line; totals are not rows.",
          items: {
            kind: "object",
            description: "One observed room: a roster line; totals are not rows.",
            properties: [
              {
                name: "name",
                node: {
                  kind: "string",
                  description: "Room name.",
                  evidence: { source: "roster", quote: "Kitchen" },
                },
              },
              {
                name: "area",
                node: {
                  kind: "number",
                  description: "Measured floor area.",
                  evidence: { source: "roster", quote: "Area: 12.5 m²" },
                  optional: true,
                },
              },
            ],
          },
        },
      },
    ],
  },
};

test("a flat reply assembles to the same tree as the equivalent nested declaration", () => {
  const result = validateSchemaInitProposal(JSON.stringify(flatReply), [notes, roster]);
  expect(result.success).toBe(true);
  if (!result.success) return;
  expect(result.proposal).toEqual(expectedTree);
});

test("a flat reply drafts end to end: rendered, walked, and with no rejection", async () => {
  const requests: ChatRequest[] = [];
  const rejected: string[] = [];
  const chat: ChatClient = {
    async complete(request) {
      requests.push(request);
      return { content: JSON.stringify(flatReply) };
    },
  };

  const draft = await initSchema([notes, roster], {
    chat,
    model: "stub-schema-author",
    onRejectedReply: (reply) => rejected.push(reply),
  });

  expect(requests).toHaveLength(1);
  expect(rejected).toEqual([]);
  expect(draft.proposal).toEqual(expectedTree);
  expect(draft.document).toMatchObject({
    type: "object",
    properties: {
      home: { type: "object", required: ["address"] },
      rooms: {
        type: "array",
        items: { type: "object", required: ["name"] },
      },
    },
  });
});

test("the prompt and repair prompt describe the flat format and keep the one-fact and freeText rules", () => {
  const base = initialSchemaInitPrompt([notes], "stub-model");
  const system = base.messages[0]!.content;
  expect(system).toContain("FLAT");
  expect(system).toContain('The root group\'s path is the empty string ""');
  expect(system).toContain("ends in []");
  expect(system).toContain("row rule");
  // The one-fact and freeText rules survive the format change.
  expect(system).toContain("Each leaf holds one fact");
  expect(system).toContain("freeText: true, meaning it is judged on presence only");
  // A short example rides the system prompt, including the null-optional wire members.
  expect(system).toContain('"groups":');
  expect(system).toContain('"fields":');
  expect(system).toContain('"optional":null');

  const repair = repairSchemaInitPrompt(base, "{}", ["a problem"], 1);
  expect(repair.messages[0]!.content).toBe(system);
});

test.each([
  [
    "a field whose parent group is undeclared",
    {
      groups: [{ path: "", description: "A draft." }],
      fields: [
        {
          path: "home.address",
          kind: "string",
          description: "Street address.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
      ],
    },
    /has no declared parent group "home"/u,
  ],
  [
    "duplicate field paths",
    {
      groups: [{ path: "", description: "A draft." }],
      fields: [
        {
          path: "address",
          kind: "string",
          description: "Street address.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
        {
          path: "address",
          kind: "string",
          description: "Street address again.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
      ],
    },
    /duplicate path "address"/u,
  ],
  [
    "duplicate group paths",
    {
      groups: [
        { path: "", description: "A draft." },
        { path: "home", description: "One." },
        { path: "home", description: "Two." },
      ],
      fields: [
        {
          path: "home.address",
          kind: "string",
          description: "Street address.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
      ],
    },
    /duplicate path "home"/u,
  ],
  [
    "a path that is both a group and a field",
    {
      groups: [
        { path: "", description: "A draft." },
        { path: "home", description: "A home." },
      ],
      fields: [
        {
          path: "home",
          kind: "string",
          description: "A field with the group's path.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
        {
          path: "home.address",
          kind: "string",
          description: "Street address.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
      ],
    },
    /both a group and a field/u,
  ],
  [
    "an empty group",
    {
      groups: [
        { path: "", description: "A draft." },
        { path: "home", description: "A home with nothing in it." },
      ],
      fields: [],
    },
    /is empty/u,
  ],
  [
    "a malformed path segment",
    {
      groups: [{ path: "", description: "A draft." }],
      fields: [
        {
          path: "home..address",
          kind: "string",
          description: "A broken path.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
      ],
    },
    /malformed path/u,
  ],
  [
    "a field whose final segment ends in []",
    {
      groups: [{ path: "", description: "A draft." }],
      fields: [
        {
          path: "rooms[]",
          kind: "string",
          description: "A field pretending to be a collection.",
          evidence: { source: "field-notes", quote: "12 High Street" },
        },
      ],
    },
    /final segment must not end in \[\]/u,
  ],
])("each assembly problem is named: %s", (_name, reply, expectedProblem) => {
  const result = validateSchemaInitProposal(JSON.stringify(reply), [notes, roster]);
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(result.problems.some((problem) => expectedProblem.test(problem))).toBe(true);
});

test("an assembly problem reaches the repair loop as a named problem, and a corrected reply succeeds", async () => {
  const broken = JSON.stringify({
    groups: [{ path: "", description: "A draft." }],
    fields: [
      {
        path: "home.address",
        kind: "string",
        description: "Street address.",
        evidence: { source: "field-notes", quote: "12 High Street" },
      },
    ],
  });
  const repaired = JSON.stringify({
    groups: [
      { path: "", description: "A reviewable draft grounded in the named samples." },
      { path: "home", description: "Home identity." },
    ],
    fields: [
      {
        path: "home.address",
        kind: "string",
        description: "Street address.",
        evidence: { source: "field-notes", quote: "12 High Street" },
        optional: null,
        format: null,
        freeText: null,
        enum: null,
      },
    ],
  });
  const requests: ChatRequest[] = [];
  const chat: ChatClient = {
    async complete(request) {
      requests.push(request);
      return { content: requests.length === 1 ? broken : repaired };
    },
  };

  const draft = await initSchema([notes], { chat, model: "stub-schema-author" });

  expect(requests).toHaveLength(2);
  const repairTurn = requests[1]!.messages.at(-1)!.content;
  expect(repairTurn).toContain("Repair 1");
  expect(repairTurn).toContain('has no declared parent group "home"');
  expect(draft.proposal.root.properties).toHaveLength(1);
});

/** Every object schema node in the wire schema, including nested items and properties. */
const objectSchemasOf = (node: unknown): Record<string, unknown>[] => {
  if (Array.isArray(node)) return node.flatMap(objectSchemasOf);
  if (node === null || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const here =
    record["type"] === "object" && typeof record["properties"] === "object" ? [record] : [];
  return [...here, ...Object.values(record).flatMap(objectSchemasOf)];
};

test("the wire schema is strict-compatible: no oneOf, no $ref, no $schema, every object closed", () => {
  const serialized = JSON.stringify(schemaInitFlatProposalJsonSchema);
  expect(serialized).not.toContain("oneOf");
  expect(serialized).not.toContain("$ref");
  expect(serialized).not.toContain("$schema");

  const objects = objectSchemasOf(schemaInitFlatProposalJsonSchema);
  expect(objects.length).toBeGreaterThan(0);
  for (const object of objects) {
    const properties = object["properties"] as Record<string, unknown>;
    expect(object["additionalProperties"]).toBe(false);
    expect(object["required"]).toEqual(Object.keys(properties));
  }

  // The members the parser treats as optional arrive as type unions with null.
  const fieldWire = objectSchemasOf(schemaInitFlatProposalJsonSchema).find((object) =>
    Object.hasOwn(object["properties"] as object, "evidence"),
  )!;
  const properties = fieldWire["properties"] as Record<string, { type?: string[] }>;
  for (const name of ["optional", "format", "freeText", "enum"]) {
    expect(properties[name]!.type).toContain("null");
  }
});

test("the wire schema the prompt request carries is the flat one", () => {
  const request = initialSchemaInitPrompt([notes], "stub-model");
  expect(request.responseFormat.json_schema.schema).toBe(schemaInitFlatProposalJsonSchema);
});
