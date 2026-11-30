/**
 * @file Every strategy's captured calls carry the collection's items
 * description — the shared row rule. The fixture's marker is distinctive, so
 * the assertions are on what the stub actually received: the wire schema in
 * schema mode, the system message in prompt mode, the inventory and presence
 * instructions as text. Stub chat only; no model, no network.
 */
import path from "node:path";

import { afterEach, expect, test } from "vitest";

import { loadCorpus } from "../corpus/loader.js";
import { runEval } from "./run.js";
import { stubChat } from "./test-support/stub-chat.js";
import {
  copiedCorpus,
  editJson,
  FIXTURE_ANCHOR_CORPUS,
  FIXTURE_ROW_RULES_CORPUS,
  removeTemporaries,
} from "./test-support/corpus.js";
import { parseSchemaPlan, SCHEMA_PLAN_CONTRACT_VERSION } from "@azx/ribo-core";

afterEach(() => {
  removeTemporaries();
});

/** The fixture's distinctive row rule, stated on the collection's items. */
const MARKER =
  "ROW RULE MARKER: one row per installed measure; totals, subtotals and component lines are not rows.";

/** The anchor fixture's collection gets the marker injected on its items description. */
const markedAnchorCorpus = () =>
  copiedCorpus(FIXTURE_ANCHOR_CORPUS, (dir) => {
    editJson(path.join(dir, "schema.json"), (document) => {
      const properties = document["properties"] as Record<string, Record<string, unknown>>;
      const upgrades = properties["upgrades"]!;
      (upgrades["items"] as Record<string, unknown>)["description"] = MARKER;
    });
  });

/** The row-rules fixture's manifest switched to prompt mode. */
const rowRulesPromptModeCorpus = () =>
  copiedCorpus(FIXTURE_ROW_RULES_CORPUS, (dir) => {
    editJson(path.join(dir, "manifest.json"), (document) => {
      (document["prompt"] as Record<string, unknown>)["fieldDescriptions"] = "prompt";
    });
  });

/** The wire schema a captured request carried, as its serialized text. */
const wireSchema = (request: {
  responseFormat: { json_schema: { schema: unknown; name: string } };
}): string => JSON.stringify(request.responseFormat.json_schema.schema);

const systemMessage = (request: {
  messages: readonly { role: string; content: string }[];
}): string => request.messages.find((message) => message.role === "system")?.content ?? "";

const nameOf = (request: { responseFormat: { json_schema: { name: string } } }): string =>
  request.responseFormat.json_schema.name;

/** Does the request's wire schema describe the collection at all? An inventory call asks no fields. */
const touchesCollection = (request: {
  responseFormat: { json_schema: { schema: unknown; name: string } };
}): boolean =>
  !nameOf(request).endsWith("-inventory") && wireSchema(request).includes('"upgrades"');

test("single-shot carries the row rule in the wire schema, and not in the prompt", async () => {
  const corpus = loadCorpus(FIXTURE_ROW_RULES_CORPUS);
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["single-shot"], model: "ribo-test" });

  const extraction = chat.calls.filter((request) => touchesCollection(request));
  expect(extraction.length).toBeGreaterThan(0);
  for (const request of extraction) {
    expect(wireSchema(request)).toContain(MARKER);
    expect(systemMessage(request)).not.toContain(MARKER);
  }
});

test("single-shot in prompt mode carries the row rule in the system message, not the wire schema", async () => {
  const corpus = loadCorpus(rowRulesPromptModeCorpus());
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["single-shot"], model: "ribo-test" });

  const extraction = chat.calls.filter((request) => touchesCollection(request));
  expect(extraction.length).toBeGreaterThan(0);
  for (const request of extraction) {
    expect(systemMessage(request)).toContain(MARKER);
    expect(wireSchema(request)).not.toContain(MARKER);
  }
});

test("per-group carries the row rule on every group call", async () => {
  const corpus = loadCorpus(FIXTURE_ROW_RULES_CORPUS);
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["per-group"], model: "ribo-test" });

  const groupCalls = chat.calls.filter((request) => touchesCollection(request));
  expect(groupCalls.length).toBeGreaterThan(0);
  for (const request of groupCalls) expect(wireSchema(request)).toContain(MARKER);
});

test("a partitioned per-group group's anchor inventory and piece fills carry the row rule", async () => {
  const corpus = loadCorpus(markedAnchorCorpus());
  const chat = stubChat();
  await runEval(corpus, chat, {
    strategies: ["per-group"],
    model: "ribo-test",
    splitCaps: { maxNullableUnionsPerGroup: 2 },
  });

  // The anchor's inventory call reads the row rule the schema states.
  const inventory = chat.calls.filter((request) => nameOf(request).endsWith("-inventory"));
  expect(inventory.length).toBeGreaterThan(0);
  for (const request of inventory) expect(systemMessage(request)).toContain(MARKER);

  // And every piece fill of the partitioned collection carries it on the wire.
  const fills = chat.calls.filter((request) => touchesCollection(request));
  expect(fills.length).toBeGreaterThan(0);
  for (const request of fills) expect(wireSchema(request)).toContain(MARKER);
});

test("planned carries the row rule on every semantic piece's calls", async () => {
  const corpus = loadCorpus(FIXTURE_ROW_RULES_CORPUS);
  const plan = parseSchemaPlan(
    {
      version: SCHEMA_PLAN_CONTRACT_VERSION,
      schemaFingerprint: "a".repeat(64),
      fieldPaths: ["upgrades.measure", "upgrades.cost", "site.name"],
      pieces: [
        {
          name: "Measures",
          description: "Each measure's name and cost stay together.",
          key: "upgrades",
          paths: ["upgrades.measure", "upgrades.cost"],
        },
        {
          name: "Site",
          description: "The site's name is its own piece.",
          key: "site",
          paths: ["site.name"],
        },
      ],
      provenance: {
        model: "planning-stub",
        backend: "stub-backend",
        createdAt: "2026-12-02T09:00:00.000Z",
      },
    },
    corpus.schema,
  );
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["planned"], model: "ribo-test" }, { plan });

  const pieceCalls = chat.calls.filter((request) => touchesCollection(request));
  expect(pieceCalls.length).toBeGreaterThan(0);
  for (const request of pieceCalls) expect(wireSchema(request)).toContain(MARKER);
});

test("presence-narrowed carries the row rule in the presence prompt and the fill wire schemas", async () => {
  const corpus = loadCorpus(FIXTURE_ROW_RULES_CORPUS);
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["presence-narrowed"], model: "ribo-test" });

  const presence = chat.calls.filter((request) => nameOf(request) === "upgrades-presence");
  expect(presence.length).toBeGreaterThan(0);
  for (const request of presence) expect(systemMessage(request)).toContain(MARKER);

  const fills = chat.calls.filter((request) => touchesCollection(request));
  expect(fills.length).toBeGreaterThan(0);
  for (const request of fills) expect(wireSchema(request)).toContain(MARKER);
});

test("per-row carries the row rule in the inventory instructions and the batched fill wire schemas", async () => {
  const corpus = loadCorpus(FIXTURE_ROW_RULES_CORPUS);
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["per-row"], model: "ribo-test" });

  const inventory = chat.calls.filter((request) => nameOf(request).endsWith("-inventory"));
  expect(inventory.length).toBeGreaterThan(0);
  for (const request of inventory) expect(systemMessage(request)).toContain(MARKER);

  const batched = chat.calls.filter((request) => nameOf(request).endsWith("-batched"));
  expect(batched.length).toBeGreaterThan(0);
  for (const request of batched) expect(wireSchema(request)).toContain(MARKER);
});

test("per-row in prompt mode carries the row rule in the batched fill's system message", async () => {
  const corpus = loadCorpus(rowRulesPromptModeCorpus());
  const chat = stubChat();
  await runEval(corpus, chat, { strategies: ["per-row"], model: "ribo-test" });

  const batched = chat.calls.filter((request) => nameOf(request).endsWith("-batched"));
  expect(batched.length).toBeGreaterThan(0);
  for (const request of batched) {
    expect(systemMessage(request)).toContain(MARKER);
    expect(wireSchema(request)).not.toContain(MARKER);
  }
});
