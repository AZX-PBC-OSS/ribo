/**
 * @file The per-row eval strategy (ADR 0054): one whole-schema inventory pass
 * lists every collection's rows, then every collection group fills batched —
 * one call per split piece, every reply element keyed by its row id — while
 * singletons and loose leaves stay with the fill phase's own one-instance
 * handling of them.
 *
 * Every run here is driven by a stub chat keyed by the request's wire name —
 * nothing touches a model or the network. The bounds are read off
 * `describeCalls`, never restated.
 */
import { describeExtraction, scriptedChat } from "@azx/ribo-core";
import type { ChatRequest } from "@azx/ribo-core";
import { afterEach, expect, test } from "vitest";

import { loadCorpus } from "../corpus/loader.js";
import { describeCalls } from "../inspect/calls.js";
import { measurePromptChars } from "./prompt-size.js";
import { runEval } from "./run.js";
import { scoreEvalRun } from "./score.js";
import { PER_ROW_INSTANCE_CAP } from "./strategy.js";
import { estimateSpend } from "./spend-guard.js";
import { buildEvalTarget } from "./target.js";
import { FIXTURE_PER_ROW_CORPUS, removeTemporaries } from "./test-support/corpus.js";
import type { EvalSplitCaps } from "./types.js";

afterEach(() => {
  removeTemporaries();
});

/** The run's union cap: the fixture is under it, so no group partitions. */
const CAPS: EvalSplitCaps = { maxNullableUnionsPerGroup: 16 };

/** The rows the fixture's transcript describes, per collection. */
const SYSTEMS = ["furnace", "boiler"];
const MATERIALS = ["fiberglass batts", "mineral wool"];

/** An enveloped leaf value, as the wire schema carries it. */
const env = (value: unknown) => ({ value, confidence: 0.9, sourceSpan: String(value) });

/** The inventory reply: one whole-schema roster, every row a current candidate. */
const rosterReply = (): string =>
  JSON.stringify({
    systems: SYSTEMS.map((name, index) => ({
      mentionSpan: name,
      discriminator: `system ${index + 1}`,
      distinguishedBy: index === 0 ? "" : `after system ${index}`,
      eligibility: "current",
      eligibilitySpan: null,
    })),
    materials: MATERIALS.map((kind, index) => ({
      mentionSpan: kind,
      discriminator: `material ${index + 1}`,
      distinguishedBy: index === 0 ? "" : `after material ${index}`,
      eligibility: "current",
      eligibilitySpan: null,
    })),
  });

/** One batched fill's reply: the piece's leaves for every listed id. */
const fillReply = (
  key: string,
  rows: readonly (readonly [string, Record<string, unknown>])[],
): string =>
  JSON.stringify({
    [key]: rows.map(([id, leaves]) => ({ instanceId: id, ...leaves })),
  });

/**
 * The stub chat behind the per-row fixture: the one inventory call, the two
 * collections' batched fills and the singleton's fill. The values match the
 * case's expectations, so a run scores clean.
 */
const perRowStubChat = () =>
  scriptedChat((request: ChatRequest) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "ribo-eval-inventory") return rosterReply();
    if (name === "ribo-eval-systems-fill-batched")
      return fillReply(
        "systems",
        SYSTEMS.map((row, index) => [`systems-${index + 1}`, { name: env(row), fuel: env("gas") }]),
      );
    if (name === "ribo-eval-materials-fill-batched")
      return fillReply(
        "materials",
        MATERIALS.map((kind, index) => [
          `materials-${index + 1}`,
          { kind: env(kind), cost: env(index === 0 ? 120 : 340) },
        ]),
      );
    if (name === "ribo-eval-site-fill")
      return JSON.stringify({ site: { name: env("the bungalow") } });
    throw new Error(`unexpected request: ${name}`);
  });

/** The per-row call count the inspect report reads, under the test's caps. */
const callsFor = () => {
  const corpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
  return describeCalls(describeExtraction({ schema: corpus.schema, ...CAPS }), CAPS);
};

/** The spend estimate for a per-row arm over the fixture, under the test's caps. */
const estimateOf = (maxRetries?: number) =>
  estimateSpend({
    corpus: loadCorpus(FIXTURE_PER_ROW_CORPUS),
    arms: [
      {
        strategies: ["per-row"],
        model: "ribo-test",
        splitCaps: CAPS,
        ...(maxRetries === undefined ? {} : { maxRetries }),
      },
    ],
    backend: "openai-compatible",
    model: "ribo-test",
  });

test("per-row inventories two collections, fills them and the singleton by row id, and scores", async () => {
  const corpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
  const chat = perRowStubChat();

  const results = await runEval(corpus, chat, {
    strategies: ["per-row"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  expect(results).toHaveLength(corpus.cases.length);
  expect(results[0]?.status).toBe("extracted");
  // The rows are placed by roster id: each collection's leaves land on the
  // rows the inventory named, in roster order.
  const fields = results[0]?.fields as Record<string, unknown>;
  const systems = (fields["systems"] ?? []) as readonly Record<string, unknown>[];
  const materials = (fields["materials"] ?? []) as readonly Record<string, unknown>[];
  const site = fields["site"] as Record<string, unknown>;
  expect(systems.map((row) => (row["name"] as { value: string }).value)).toEqual(SYSTEMS);
  expect(materials.map((row) => (row["cost"] as { value: number }).value)).toEqual([120, 340]);
  expect((site["name"] as { value: string }).value).toBe("the bungalow");

  // The run scores its expectations: the asserted cells correct, and no
  // cell judged wrong or hallucinated (the unmentioned leaves are
  // unscorable, not misses).
  const score = scoreEvalRun(corpus, results);
  const cells = Object.values(score.cases[0]?.cells ?? {});
  expect(cells.length).toBeGreaterThan(0);
  expect(cells.some((cell) => cell.verdict === "correct")).toBe(true);
  expect(cells.every((cell) => cell.verdict !== "wrong" && cell.verdict !== "hallucinated")).toBe(
    true,
  );

  // One whole-schema inventory call, one batched fill per collection piece,
  // one fill for the singleton — and no presence question anywhere.
  const names = chat.calls.map((request: ChatRequest) => request.responseFormat.json_schema.name);
  expect(names.filter((name) => name.endsWith("-inventory"))).toHaveLength(1);
  expect(names.filter((name) => name.endsWith("-batched"))).toHaveLength(2);
  expect(names.filter((name) => name === "ribo-eval-site-fill")).toHaveLength(1);
  expect(names.some((name) => name.endsWith("-presence"))).toBe(false);
});

test("the per-row bound is one inventory call plus every split piece, times the retries", () => {
  const report = callsFor();
  // The fixture's split: two collections and the singleton, one piece each.
  expect(report.perRow).toBe(1 + 3);
  expect(report.perRowReason).toBeUndefined();

  // The estimate reads the report's own count and applies the retry
  // multiplier the caller set — never a second derivation.
  for (const maxRetries of [0, 1, 2]) {
    const estimate = estimateOf(maxRetries);
    const rung = estimate.arms[0]?.rungs[0];
    const bound = report.perRow;
    expect(bound).not.toBeNull();
    expect(rung?.strategy).toBe("per-row");
    expect(rung?.calls).toBe(bound);
    expect(estimate.arms[0]?.callsPerCase).toBe((bound ?? 0) * (1 + maxRetries));
  }
});

test("a stub run's actual calls and prompts never exceed the estimate's bounds", async () => {
  const corpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
  const estimate = estimateOf();
  const bound = estimate.callsPerCase * estimate.caseCount;
  const promptTokensPerCall = estimate.arms[0]?.promptTokensPerCall ?? 0;
  const promptChars = promptTokensPerCall * 4; // CHARS_PER_TOKEN

  const chat = perRowStubChat();
  const results = await runEval(corpus, chat, {
    strategies: ["per-row"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  const metered = results.reduce((total, entry) => total + (entry.usage?.calls ?? 0), 0);
  expect(results.every((entry) => entry.status === "extracted")).toBe(true);
  expect(chat.calls.length).toBeLessThanOrEqual(bound);
  expect(metered).toBeLessThanOrEqual(bound);
  for (const request of chat.calls) {
    const size =
      request.messages.reduce((total, message) => total + message.content.length + 8, 0) +
      JSON.stringify(request.responseFormat.json_schema.schema).length;
    expect(size, `request "${request.responseFormat.json_schema.name}"`).toBeLessThanOrEqual(
      promptChars,
    );
  }
});

test("a malformed inventory reply retries and the run still extracts", async () => {
  const corpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
  let inventoryCalls = 0;
  const replies: Record<string, string> = {
    "ribo-eval-systems-fill-batched": fillReply(
      "systems",
      SYSTEMS.map((row, index) => [`systems-${index + 1}`, { name: env(row), fuel: env("gas") }]),
    ),
    "ribo-eval-materials-fill-batched": fillReply(
      "materials",
      MATERIALS.map((kind, index) => [
        `materials-${index + 1}`,
        { kind: env(kind), cost: env(index === 0 ? 120 : 340) },
      ]),
    ),
    "ribo-eval-site-fill": JSON.stringify({ site: { name: env("the bungalow") } }),
  };
  const chat = scriptedChat((request: ChatRequest) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "ribo-eval-inventory") {
      inventoryCalls += 1;
      // A malformed first reply — not the roster's shape.
      return inventoryCalls === 1 ? '"not a roster"' : rosterReply();
    }
    const reply = replies[name];
    if (reply === undefined) throw new Error(`unexpected request: ${name}`);
    return reply;
  });

  const results = await runEval(corpus, chat, {
    strategies: ["per-row"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  expect(inventoryCalls).toBe(2);
  expect(results[0]?.status).toBe("extracted");
});

test(`a roster over the instance cap of ${PER_ROW_INSTANCE_CAP} refuses the case, naming the cap and the count`, async () => {
  const corpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
  const overCap = PER_ROW_INSTANCE_CAP + 1;
  const chat = scriptedChat((request: ChatRequest) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "ribo-eval-inventory") {
      return JSON.stringify({
        systems: Array.from({ length: overCap }, (_, index) => ({
          mentionSpan: `row ${index}`,
          discriminator: `system ${index + 1}`,
          distinguishedBy: index === 0 ? "" : `after system ${index}`,
          eligibility: "current",
          eligibilitySpan: null,
        })),
        materials: [],
      });
    }
    throw new Error(`unexpected request: ${name}`);
  });

  const results = await runEval(corpus, chat, {
    strategies: ["per-row"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  expect(results[0]?.status).toBe("failed");
  expect(results[0]?.error).toContain(String(overCap));
  expect(results[0]?.error).toContain(`cap of ${PER_ROW_INSTANCE_CAP}`);
});

test("a per-row,per-group ladder runs, and per-row still prices and measures without the presence walk", async () => {
  const corpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
  const chat = perRowStubChat();

  const results = await runEval(corpus, chat, {
    strategies: ["per-row", "per-group"],
    model: "ribo-test",
    splitCaps: CAPS,
  });
  expect(results[0]?.status).toBe("extracted");
  expect(results[0]?.usage?.strategy ?? "").toBe("per-row");

  // Building the target for a per-row arm does not walk groups — the walk
  // is presence-narrowed's alone, and it would refuse this arm's schemas.
  const { groups } = buildEvalTarget(
    corpus.schema,
    corpus.manifest.prompt,
    corpus.manifest.name,
    CAPS,
    ["per-row"],
  );
  expect(groups).toEqual([]);

  // The prompt measurement is taken over the run's own target, where the
  // per-row calls are in scope.
  const { target } = buildEvalTarget(
    corpus.schema,
    corpus.manifest.prompt,
    corpus.manifest.name,
    CAPS,
    ["per-row"],
  );
  expect(
    measurePromptChars(
      {
        target,
        groups: [],
        transcript: "x".repeat(200),
        splitCaps: CAPS,
      },
      ["per-row"],
    ),
  ).toBeGreaterThan(0);
});
