import { describe, expect, test } from "vitest";
import { z } from "zod";

import { enveloped } from "../../provenance/enveloped.js";
import type { ChatClient, ChatRequest } from "../../phases/chat-client.js";
import type { ExtractionTarget } from "../extractor.js";
import { scopedInstanceExtractor, singletonFillScope } from "./instance-fill.js";
import { schemaInventory } from "./schema-inventory.js";

/**
 * Must-fail tests for the schema-driven inventory and fill instructions. All
 * calls run against a stub {@link ChatClient} keyed by the request's schema
 * name, so nothing here touches a model or the network.
 */

// --- A three-group target: two collections (`widgets`, `gadgets`) and one singleton (`house`). ---

const widgetValues = z
  .object({
    color: z.string().nullable().optional(),
    size: z.number().nullable().optional(),
  })
  .strict();

const houseValues = z
  .object({
    name: z.string().nullable().optional(),
  })
  .strict();

const demoValuesSchema = z
  .object({
    widgets: z.array(widgetValues).optional(),
    gadgets: z.array(widgetValues).optional(),
    house: houseValues.optional(),
  })
  .strict();

type DemoValues = z.infer<typeof demoValuesSchema>;

const demoExtractionSchema = enveloped(demoValuesSchema);

const target: ExtractionTarget<DemoValues> = {
  name: "demo",
  extractionSchema: demoExtractionSchema,
  instructions: "Demo extraction instructions.",
  examples: [],
};

/** A stub chat keyed by the response schema name: inventory, fill, or error. */
function stubChat(respond: (request: ChatRequest) => string): {
  chat: ChatClient;
  requests: ChatRequest[];
} {
  const requests: ChatRequest[] = [];
  const chat: ChatClient = {
    complete: async (request) => {
      requests.push(request);
      return {
        content: respond(request),
        finishReason: "stop",
        usage: request.responseFormat.json_schema.name.endsWith("inventory")
          ? { promptTokens: 11, completionTokens: 7 }
          : { promptTokens: 3, completionTokens: 5 },
      };
    },
  };
  return { chat, requests };
}

/** The roster a two-widget transcript would return: one current candidate each. */
const twoWidgetRoster = {
  widgets: [
    {
      mentionSpan: "the red widget",
      discriminator: "the red widget",
      distinguishedBy: "",
      eligibility: "current",
      eligibilitySpan: null,
    },
    {
      mentionSpan: "the blue widget",
      discriminator: "the blue widget",
      distinguishedBy: "the other one",
      eligibility: "current",
      eligibilitySpan: null,
    },
  ],
  gadgets: [],
};

const env = <const V>(value: V, sourceSpan: string | null) => ({
  value,
  sourceSpan,
  confidence: 1,
});

const widgetFillResponse = (color: string, size: number): string =>
  JSON.stringify({
    widgets: {
      color: env(color, color),
      size: env(size, String(size)),
    },
  });

const houseFillResponse = JSON.stringify({
  house: { name: env("main", "main house") },
});

/** An inventory-plus-fill stub: the roster on the inventory call, fills by group. */
function twoRowChat(): { chat: ChatClient; requests: ChatRequest[] } {
  return stubChat((request) => {
    // The fill phase appends the instance index to the schema name.
    const name = request.responseFormat.json_schema.name;
    if (name === "demo-inventory") return JSON.stringify(twoWidgetRoster);
    if (name.startsWith("demo-widgets-fill")) return widgetFillResponse("red", 5);
    if (name.startsWith("demo-house-fill")) return houseFillResponse;
    throw new Error(`unexpected request: ${name}`);
  });
}

const groupDescriptions = {
  widgets: "One widget per distinct colour the speaker mentions",
  gadgets: "One gadget per distinct gadget",
};

function makeInventory(chat: ChatClient) {
  return schemaInventory({ target, chat, model: "demo-model", groupDescriptions });
}

// --- Roster schema ---------------------------------------------------------------

describe("schemaInventory — roster schema", () => {
  // THE CAST: reading the shape keys off a `z.ZodType<Roster>` — the same
  // narrowing split-schema's fieldAt does once.
  const rosterShapeKeys = (rosterSchema: z.ZodType): readonly string[] => {
    const shape = (rosterSchema as unknown as z.ZodObject<z.ZodRawShape>).shape;
    return Object.keys(shape);
  };

  test("is keyed by exactly the target's collection groups", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    expect(inv.collectionGroups).toEqual(["widgets", "gadgets"]);
    expect(rosterShapeKeys(inv.rosterSchema)).toEqual(["widgets", "gadgets"]);
  });

  test("a later candidate with an empty distinguishedBy parses, not fails (ADR 0052)", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    const parsed = inv.rosterSchema.safeParse({
      widgets: [
        {
          mentionSpan: "the red widget",
          discriminator: "the red widget",
          distinguishedBy: "",
          eligibility: "current",
          eligibilitySpan: null,
        },
        {
          mentionSpan: "the blue widget",
          discriminator: "the blue widget",
          distinguishedBy: "",
          eligibility: "current",
          eligibilitySpan: null,
        },
      ],
      gadgets: [],
    });
    expect(parsed.success).toBe(true);
  });

  test("keeps ADR 0025's empty-string-for-absent-span rule on the wire", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    const serialized = JSON.stringify(
      z.toJSONSchema(inv.rosterSchema, { target: "draft-2020-12" }),
    );
    // No nullable rendering on the absent span — depth 12 is the ceiling.
    expect(serialized).not.toContain('"distinguishedBy":{"anyOf"');
    expect(serialized).not.toContain('"distinguishedBy":{"type":["string","null"]}');
    // Both eligibility verdicts, each a const — not a nullable field.
    expect(serialized).toContain('"const":"current"');
    expect(serialized).toContain('"const":"not-current"');
  });
});

// --- Inventory instructions ------------------------------------------------------

describe("schemaInventory — instructions", () => {
  test("names each collection group with its supplied description", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    expect(inv.inventoryInstructions).toContain("- `widgets` — One widget per distinct colour");
    expect(inv.inventoryInstructions).toContain("- `gadgets` — One gadget per distinct gadget");
    expect(inv.inventoryInstructions).not.toContain("house");
  });

  test("falls back to the group property's zod description", () => {
    const described = z.strictObject({
      widgets: demoExtractionSchema.shape.widgets.describe("One widget per colour"),
      gadgets: demoExtractionSchema.shape.gadgets,
      house: demoExtractionSchema.shape.house,
    });
    const describedTarget: ExtractionTarget<DemoValues> = {
      name: "demo",
      extractionSchema: described,
      instructions: "Demo extraction instructions.",
      examples: [],
    };
    const inv = schemaInventory({
      target: describedTarget,
      chat: stubChat(() => "{}").chat,
      model: "demo-model",
    });
    expect(inv.inventoryInstructions).toContain("One widget per colour");
    expect(inv.inventoryInstructions).toContain("- `gadgets` — every recordable `gadgets` row");
  });

  test("states the eligibility vocabulary and the absence form", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    expect(inv.inventoryInstructions).toContain('"not-current"');
    expect(inv.inventoryInstructions).toContain('"stated"');
    expect(inv.inventoryInstructions).toContain("character-for-character");
  });
});

// --- Fill instructions -----------------------------------------------------------

describe("schemaInventory — fill instructions", () => {
  test("names the positive row and every sibling row", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    const scope = {
      groupKey: "widgets",
      positive: twoWidgetRoster.widgets[0]!,
      positiveIndex: 0,
      siblings: [twoWidgetRoster.widgets[1]!],
      excluded: [],
    };
    const text = inv.buildFillInstructions("widgets", scope);
    expect(text).toContain("the red widget");
    expect(text).toContain("the blue widget");
    expect(text).toContain("ONE widgets record");
  });

  test("names the excluded rows as belonging nowhere", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    const excluded = {
      mentionSpan: "a better widget",
      discriminator: "the hypothetical widget",
      distinguishedBy: "hypothetical",
      eligibility: "not-current",
      eligibilitySpan: "if we ever got a better widget",
    };
    const scope = {
      groupKey: "widgets",
      positive: twoWidgetRoster.widgets[0]!,
      positiveIndex: 0,
      siblings: [],
      excluded: [excluded],
    };
    const text = inv.buildFillInstructions("widgets", scope);
    expect(text).toContain("the hypothetical widget");
    expect(text).toContain("report nothing");
  });

  test("renders the singleton scope the fill phase hands it", () => {
    const inv = makeInventory(stubChat(() => "{}").chat);
    const text = inv.buildFillInstructions("house", singletonFillScope("house"));
    expect(text).toContain("the house record");
    expect(text).not.toContain("Do not report");
    expect(text).not.toContain("report nothing");
  });
});

// --- End to end ------------------------------------------------------------------

describe("schemaInventory — end to end", () => {
  test("extracts a two-row collection through scopedInstanceExtractor", async () => {
    const { chat, requests } = twoRowChat();
    const inv = makeInventory(chat);
    const extractor = scopedInstanceExtractor({
      target,
      chat,
      model: "demo-model",
      inventory: inv.inventory,
      buildFillInstructions: inv.buildFillInstructions,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    const widgets = result.fields.widgets;
    expect(widgets).toHaveLength(2);
    expect(widgets[0]!.color).toEqual(env("red", "red"));
    expect(widgets[1]!.color).toEqual(env("red", "red"));
    expect(requests.length).toBeGreaterThan(1);
  });

  test("zero candidates and stated-empty both seed [] and record the spans", async () => {
    const { chat } = stubChat((request) => {
      if (request.responseFormat.json_schema.name === "demo-inventory") {
        return JSON.stringify({
          widgets: { stated: "none", span: "no widgets in this house" },
          gadgets: [],
        });
      }
      return houseFillResponse;
    });
    const inv = makeInventory(chat);
    const extractor = scopedInstanceExtractor({
      target,
      chat,
      model: "demo-model",
      inventory: inv.inventory,
      buildFillInstructions: inv.buildFillInstructions,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    expect(result.fields).toEqual({
      widgets: [],
      gadgets: [],
      house: { name: env("main", "main house") },
    });
    expect(result.statedEmptyGroups).toEqual({ widgets: "no widgets in this house" });
  });

  test("the inventory call's real token usage reaches the usage totals", async () => {
    const { chat, requests } = twoRowChat();
    const inv = makeInventory(chat);
    const extractor = scopedInstanceExtractor({
      target,
      chat,
      model: "demo-model",
      inventory: inv.inventory,
      buildFillInstructions: inv.buildFillInstructions,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    // One inventory call at 11 prompt tokens, plus every fill call at 3.
    const inventoryCalls = requests.filter(
      (r) => r.responseFormat.json_schema.name === "demo-inventory",
    ).length;
    expect(inventoryCalls).toBe(1);
    expect(result.usage.calls).toBe(requests.length);
    expect(result.usage.promptTokens).toBe(11 + 3 * (requests.length - 1));
    expect(result.usage.completionTokens).toBe(7 + 5 * (requests.length - 1));
  });
});
