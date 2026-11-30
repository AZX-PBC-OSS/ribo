import { z } from "zod";
import { describe, expect, test } from "vitest";

import { enveloped } from "../../provenance/enveloped.js";
import { SchemaParseError } from "../schema-parse-error.js";
import type { ChatClient, ChatRequest } from "../../phases/chat-client.js";
import type { ExtractionTarget } from "../extractor.js";
import { perGroupCallCount, perGroupPlan } from "./per-group.js";
import { perGroupExtractor } from "./per-group.js";
import { schemaInventory } from "../scoped-instance/schema-inventory.js";
import type { Roster } from "../inventory-types.js";

/**
 * Acceptance tests for the per-group inventory anchor (ADR 0052): a partitioned
 * collection group is anchored on one inventory call, and its pieces' batched
 * fills key every element by a roster id, so the pieces can never disagree on
 * rows. All calls run against stub {@link ChatClient}s keyed by the request's
 * schema name — nothing here touches a model or the network.
 */

// --- Fixture: one collection group that partitions, one singleton. ------------

const hvacValues = z.object({
  make: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  fuel: z.string().nullable().optional(),
  tonnage: z.number().nullable().optional(),
});

const anchorValues = z
  .object({
    hvac: z.array(hvacValues),
    site: z.object({ notes: z.string().nullable().optional() }).strict(),
  })
  .strict();

const anchorExtraction = enveloped(anchorValues);
type AnchorValues = z.infer<typeof anchorValues>;

const target: ExtractionTarget<AnchorValues> = {
  name: "demo-anchor",
  extractionSchema: anchorExtraction,
  instructions: "Extract the hvac and site fields. Emit a null for anything you cannot ground.",
  examples: [],
};

const env = <const V>(value: V, sourceSpan: string) => ({
  value,
  sourceSpan,
  confidence: 1,
});

/**
 * A collection of four rows. Piece A (part 0) asks make/model; piece B (part
 * 1) asks fuel/tonnage — the nullable-union cap of 4 cuts the four enveloped
 * leaves exactly there. This is the trial shape that failed the merge: the
 * real run's piece A answered four rows, piece B two.
 */
const ROW_MAKES = ["Furnace", "Heat pump", "Boiler", "Mini split"];
const ROW_FUELS = ["Natural gas", "Electric", "Oil", "Electric"];

/** The roster the anchor's inventory call returns: four current candidates. */
const hvacRoster = (distinguishedBy: (index: number) => string): Roster => ({
  hvac: ROW_MAKES.map((make, index) => ({
    mentionSpan: `the ${make.toLowerCase()}`,
    discriminator: make.toLowerCase(),
    distinguishedBy: distinguishedBy(index),
    eligibility: "current",
    eligibilitySpan: null,
  })),
});

/** Piece A's batched reply: make/model for every id, in roster order. */
const pieceAReply = (count = ROW_MAKES.length): string =>
  JSON.stringify({
    hvac: ROW_MAKES.slice(0, count).map((make, index) => ({
      instanceId: `hvac-${index + 1}`,
      make: env(make, `the ${make.toLowerCase()}`),
      model: env(`${make}-model`, `the ${make.toLowerCase()}`),
    })),
  });

/**
 * Piece B's batched reply: fuel/tonnage for every id — deliberately in
 * REVERSE roster order, so placing elements by id is what the assertions
 * observe.
 */
const pieceBReply = (count = ROW_FUELS.length): string =>
  JSON.stringify({
    hvac: ROW_FUELS.slice(0, count)
      .map((fuel, index) => ({
        instanceId: `hvac-${index + 1}`,
        fuel: env(fuel, fuel.toLowerCase()),
        tonnage: env(index + 1, String(index + 1)),
      }))
      .reverse(),
  });

/** The legacy (unanchored) piece replies: no instanceId — each piece's own
 * schema is strict over its leaf subset only. */
const legacyPieceReply = (part: 0 | 1, count: number): string =>
  JSON.stringify({
    hvac:
      part === 0
        ? ROW_MAKES.slice(0, count).map((make) => ({
            make: env(make, `the ${make.toLowerCase()}`),
            model: env(`${make}-model`, `the ${make.toLowerCase()}`),
          }))
        : ROW_FUELS.slice(0, count).map((fuel, index) => ({
            fuel: env(fuel, fuel.toLowerCase()),
            tonnage: env(index + 1, String(index + 1)),
          })),
  });

/** Roster ids as the batched fill schema names them — 1-based over roster order. */
const ids = (count: number): string[] => ROW_MAKES.slice(0, count).map((_, i) => `hvac-${i + 1}`);

/** A stub chat keyed by the response schema name, recording every request. */
function stubChat(respond: (request: ChatRequest) => string): {
  chat: ChatClient;
  requests: ChatRequest[];
} {
  const requests: ChatRequest[] = [];
  const chat: ChatClient = {
    complete: async (request) => {
      requests.push(request);
      return { content: respond(request), finishReason: "stop" };
    },
  };
  return { chat, requests };
}

const noDelay = (): Promise<void> => Promise.resolve();

/** The anchor option built over the T1 schema-driven inventory. */
function anchorInventory(chat: ChatClient) {
  const inv = schemaInventory({ target, chat, model: "demo-model" });
  return { inventory: inv.inventory };
}

/** The request names a run made, in order. */
const requestNames = (requests: readonly ChatRequest[]): string[] =>
  requests.map((r) => r.responseFormat.json_schema.name);

test("the inventory callback receives the anchored group's key", async () => {
  const groupKeys: string[] = [];
  const { chat, requests } = stubChat((request) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "demo-anchor-hvac-inventory") {
      return JSON.stringify(hvacRoster((i) => (i === 0 ? "" : "distinct")));
    }
    if (name === "demo-anchor-hvac-fill-0-batched") return pieceAReply(4);
    if (name === "demo-anchor-hvac-fill-1-batched") return pieceBReply(4);
    if (name === "demo-anchor-site") {
      return JSON.stringify({ site: { notes: env("south", "south") } });
    }
    throw new Error(`unexpected request: ${name}`);
  });
  const extractor = perGroupExtractor({
    target,
    chat,
    model: "demo-model",
    maxNullableUnionsPerGroup: 4,
    anchorInventory: {
      inventory: async (transcript, groupKey) => {
        groupKeys.push(groupKey);
        const scoped = schemaInventory({ target, chat, model: "demo-model", groups: [groupKey] });
        return scoped.inventory(transcript);
      },
    },
    delay: noDelay,
  });

  const result = await extractor.extract({ text: "the transcript", annotations: {} });
  // One anchored group, and the key it was anchored under — the provider's
  // own calls (the stub's schema names prove it) were scoped to that key.
  expect(groupKeys).toEqual(["hvac"]);
  expect(result.fields.hvac).toHaveLength(4);
  expect(requestNames(requests)[0]).toBe("demo-anchor-hvac-inventory");
});

test("a group-scoped provider's inventory prompt and roster schema name only the anchored group", async () => {
  // Two collection groups, one partitioning: the anchored group's inventory
  // call must not carry the other collection's rows.
  const waterHeaterValues = z.object({
    fuel: z.string().nullable().optional(),
    gallons: z.number().nullable().optional(),
  });
  const twoCollectionValues = z
    .object({
      hvac: z.array(hvacValues),
      waterHeater: z.array(waterHeaterValues),
      site: z.object({ notes: z.string().nullable().optional() }).strict(),
    })
    .strict();
  const twoCollectionExtraction = enveloped(twoCollectionValues);
  type TwoCollectionValues = z.infer<typeof twoCollectionValues>;
  const twoCollectionTarget: ExtractionTarget<TwoCollectionValues> = {
    name: "demo-scope",
    extractionSchema: twoCollectionExtraction,
    instructions: "Extract the hvac, waterHeater and site fields.",
    examples: [],
  };

  const { chat, requests } = stubChat((request) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "demo-scope-hvac-inventory") {
      return JSON.stringify(hvacRoster((i) => (i === 0 ? "" : "distinct")));
    }
    if (name === "demo-scope-hvac-fill-0-batched") return pieceAReply(4);
    if (name === "demo-scope-hvac-fill-1-batched") return pieceBReply(4);
    if (name === "demo-scope-waterHeater") {
      return JSON.stringify({
        waterHeater: [{ fuel: env("Natural gas", "gas"), gallons: env(50, "50") }],
      });
    }
    if (name === "demo-scope-site") {
      return JSON.stringify({ site: { notes: env("south", "south") } });
    }
    throw new Error(`unexpected request: ${name}`);
  });
  const extractor = perGroupExtractor({
    target: twoCollectionTarget,
    chat,
    model: "demo-model",
    maxNullableUnionsPerGroup: 4,
    anchorInventory: {
      inventory: async (transcript, groupKey) => {
        const scoped = schemaInventory({
          target: twoCollectionTarget,
          chat,
          model: "demo-model",
          groups: [groupKey],
        });
        return scoped.inventory(transcript);
      },
    },
    delay: noDelay,
  });

  const result = await extractor.extract({ text: "the transcript", annotations: {} });
  const inventory = requests.find(
    (r) => r.responseFormat.json_schema.name === "demo-scope-hvac-inventory",
  );
  expect(inventory).toBeDefined();
  const instructions = inventory!.messages.find((m) => m.role === "system")!.content;
  const wireSchema = JSON.stringify(inventory!.responseFormat.json_schema.schema);
  // The prompt and the roster schema are the anchored group's alone: the other
  // collection's rows are not listed, so the call cannot grow with them.
  expect(instructions).toContain("hvac");
  expect(instructions).not.toContain("waterHeater");
  expect(wireSchema).toContain("hvac");
  expect(wireSchema).not.toContain("waterHeater");
  expect(result.fields.hvac).toHaveLength(4);
});

test("the plan reports its anchored groups and the call count reads off them", () => {
  const plan = perGroupPlan({
    target,
    chat: stubChat(() => {
      throw new Error("plan construction must not dial");
    }).chat,
    model: "demo-model",
    maxNullableUnionsPerGroup: 4,
    anchorInventory: { inventory: async () => ({}) },
  });
  expect(plan.anchored).toEqual([{ key: "hvac", pieces: 2 }]);
  // Two batched fills plus the one inventory call, plus the singleton group.
  expect(perGroupCallCount(plan)).toBe(4);
});

// --- Without the option: the legacy merge failure names its cause. ------------

describe("per-group partitioned collection without anchorInventory", () => {
  test("pieces with different row counts fail the merge, naming the row-count cause", async () => {
    const { chat, requests } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-hvac-0") return legacyPieceReply(0, 4);
      if (name === "demo-anchor-hvac-1") return legacyPieceReply(1, 2);
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      delay: noDelay,
    });

    const error = await extractor.extract({ text: "the transcript", annotations: {} }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SchemaParseError);
    const message = (error as SchemaParseError).message;
    expect(message).toContain("different row counts");
    expect(message).toContain("4");
    expect(message).toContain("2");
    expect(message).toContain("anchorInventory");
    // Both pieces ran before the merge failed.
    expect(requestNames(requests)).toEqual([
      "demo-anchor-hvac-0",
      "demo-anchor-hvac-1",
      "demo-anchor-site",
    ]);
  });
});

// --- With the option ----------------------------------------------------------

describe("per-group partitioned collection with anchorInventory", () => {
  test("the trial shape parses: all rows present, piece B's fields on the ids B named", async () => {
    const { chat, requests } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-inventory") {
        return JSON.stringify(
          hvacRoster((i) => (i === 0 ? "" : `the ${ROW_MAKES[i]!.toLowerCase()}`)),
        );
      }
      if (name === "demo-anchor-hvac-fill-0-batched") return pieceAReply(4);
      if (name === "demo-anchor-hvac-fill-1-batched") return pieceBReply(4);
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      anchorInventory: anchorInventory(chat),
      delay: noDelay,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    const hvac = result.fields.hvac;
    expect(hvac).toHaveLength(4);
    // Piece A's fields, in roster order.
    expect(hvac[0]!.make).toEqual(env("Furnace", "the furnace"));
    expect(hvac[3]!.make).toEqual(env("Mini split", "the mini split"));
    // Piece B's fields landed on the rows piece B's ids named — its reply was
    // reversed, so arrival order would have misaligned every row.
    expect(hvac[0]!.fuel).toEqual(env("Natural gas", "natural gas"));
    expect(hvac[1]!.fuel).toEqual(env("Electric", "electric"));
    expect(hvac[3]!.fuel).toEqual(env("Electric", "electric"));
    expect(hvac[2]!.tonnage).toEqual(env(3, "3"));
    // One inventory call plus one batched fill per piece — the group's pieces
    // no longer make per-piece calls of their own.
    expect(requestNames(requests)).toEqual([
      "demo-anchor-inventory",
      "demo-anchor-site",
      "demo-anchor-hvac-fill-0-batched",
      "demo-anchor-hvac-fill-1-batched",
    ]);
    expect(result.usage.calls).toBe(requests.length);
  });

  test("a missing or duplicate instance id is retried, then the case parses", async () => {
    let fillAttempts = 0;
    const { chat, requests } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-inventory") {
        return JSON.stringify(hvacRoster((i) => (i === 0 ? "" : "distinct")));
      }
      if (name === "demo-anchor-hvac-fill-0-batched") {
        fillAttempts += 1;
        // First attempt drops the last id — the exactly-once check fails the
        // item retryably, and the engine re-sends the same messages.
        return fillAttempts === 1 ? pieceAReply(3) : pieceAReply(4);
      }
      if (name === "demo-anchor-hvac-fill-1-batched") return pieceBReply(4);
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      anchorInventory: anchorInventory(chat),
      delay: noDelay,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    expect(result.fields.hvac).toHaveLength(4);
    expect(
      requests.filter(
        (r) => r.responseFormat.json_schema.name === "demo-anchor-hvac-fill-0-batched",
      ),
    ).toHaveLength(2);
  });

  test("an unparseable inventory reply is retried under the fill calls' budget", async () => {
    let inventoryAttempts = 0;
    const { chat, requests } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-inventory") {
        inventoryAttempts += 1;
        // First attempt is not JSON at all; the second is the roster.
        return inventoryAttempts === 1 ? "not json at all" : JSON.stringify(hvacRoster(() => ""));
      }
      if (name === "demo-anchor-hvac-fill-0-batched") return pieceAReply(4);
      if (name === "demo-anchor-hvac-fill-1-batched") return pieceBReply(4);
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      anchorInventory: anchorInventory(chat),
      delay: noDelay,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    expect(result.fields.hvac).toHaveLength(4);
    expect(inventoryAttempts).toBe(2);
    // The failed inventory attempt's own call is reported through the unit
    // stream, not the usage totals — the engine counts what settles.
    expect(requests.length).toBe(5);
    expect(result.usage.calls).toBe(4);
  });

  test("a later candidate with an empty distinguishedBy does not fail the case", async () => {
    const { chat } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-inventory") {
        return JSON.stringify(hvacRoster(() => ""));
      }
      if (name === "demo-anchor-hvac-fill-0-batched") return pieceAReply(4);
      if (name === "demo-anchor-hvac-fill-1-batched") return pieceBReply(4);
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      anchorInventory: anchorInventory(chat),
      delay: noDelay,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    expect(result.fields.hvac).toHaveLength(4);
  });

  test("a stated-empty group yields [] with no fill call", async () => {
    const { chat, requests } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-inventory") {
        return JSON.stringify({
          hvac: { stated: "none", span: "no HVAC in this house" },
        });
      }
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      anchorInventory: anchorInventory(chat),
      delay: noDelay,
    });

    const result = await extractor.extract({ text: "the transcript", annotations: {} });
    expect(result.fields.hvac).toEqual([]);
    expect(result.statedEmptyGroups).toEqual({ hvac: "no HVAC in this house" });
    expect(requestNames(requests)).toEqual(["demo-anchor-inventory", "demo-anchor-site"]);
  });

  test("a schema with no partitioned collection makes identical calls with and without the option", async () => {
    const respond = (request: ChatRequest): string => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-hvac") {
        return JSON.stringify({
          hvac: [
            {
              make: env("Furnace", "furnace"),
              model: env("G60", "g60"),
              fuel: env("Natural gas", "gas"),
              tonnage: env(2, "2"),
            },
          ],
        });
      }
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    };
    const runWithout = stubChat(respond);
    const runWith = stubChat(respond);
    const without = perGroupExtractor({
      target,
      chat: runWithout.chat,
      model: "demo-model",
      delay: noDelay,
    });
    const withOption = perGroupExtractor({
      target,
      chat: runWith.chat,
      model: "demo-model",
      anchorInventory: anchorInventory(runWith.chat),
      delay: noDelay,
    });

    const transcript = { text: "the transcript", annotations: {} };
    const a = await without.extract(transcript);
    const b = await withOption.extract(transcript);
    expect(b.fields).toEqual(a.fields);
    // The unpartitioned collection and the singleton make exactly the calls
    // they always made — the anchor never engages on them.
    expect(requestNames(runWithout.requests)).toEqual(["demo-anchor-hvac", "demo-anchor-site"]);
    expect(requestNames(runWith.requests)).toEqual(requestNames(runWithout.requests));
  });

  test("ids the roster names are the only ids the fill schema accepts", async () => {
    const { chat, requests } = stubChat((request) => {
      const name = request.responseFormat.json_schema.name;
      if (name === "demo-anchor-inventory") {
        return JSON.stringify(hvacRoster((i) => (i === 0 ? "" : "distinct")));
      }
      if (name === "demo-anchor-hvac-fill-0-batched") return pieceAReply(4);
      if (name === "demo-anchor-hvac-fill-1-batched") return pieceBReply(4);
      if (name === "demo-anchor-site") {
        return JSON.stringify({ site: { notes: env("south", "south") } });
      }
      throw new Error(`unexpected request: ${name}`);
    });
    const extractor = perGroupExtractor({
      target,
      chat,
      model: "demo-model",
      maxNullableUnionsPerGroup: 4,
      anchorInventory: anchorInventory(chat),
      delay: noDelay,
    });
    await extractor.extract({ text: "the transcript", annotations: {} });

    // The batched fill's response schema pins instanceId to THIS run's ids —
    // the model cannot name an instance the inventory did not list.
    const fill = requests.find(
      (r) => r.responseFormat.json_schema.name === "demo-anchor-hvac-fill-1-batched",
    );
    const schema = JSON.stringify(fill!.responseFormat.json_schema.schema);
    for (const id of ids(4)) expect(schema).toContain(JSON.stringify(id));
  });
});
