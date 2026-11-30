/**
 * @file The eval per-group arm's inventory anchor (ADR 0053): the arm always
 * anchors a partitioned collection group on the schema-driven inventory, so
 * the estimate counts the inventory call, the prompt bound covers the
 * inventory and batched-fill prompts, and the 4-rows-vs-2 miscount a trial
 * hit now scores instead of failing the merge.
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
import { PER_GROUP_ANCHOR_INSTANCE_CAP } from "./strategy.js";
import { estimateSpend } from "./spend-guard.js";
import { buildEvalTarget } from "./target.js";
import { FIXTURE_ANCHOR_CORPUS, removeTemporaries } from "./test-support/corpus.js";
import type { LoadedCorpus } from "../corpus.js";
import type { EvalSplitCaps } from "./types.js";

afterEach(() => {
  removeTemporaries();
});

/** The run's union cap: low enough that the fixture's collection partitions. */
const CAPS: EvalSplitCaps = { maxNullableUnionsPerGroup: 4 };

/** The rows the fixture's transcript describes — the roster's current candidates. */
const ROWS = ["loft insulation", "heat pump", "solar PV", "battery storage"];

/** An enveloped leaf value, as the wire schema carries it. */
const env = (value: unknown) => ({ value, confidence: 0.9, sourceSpan: String(value) });

/** The inventory reply: every row a current candidate. */
const rosterReply = (count: number): string =>
  JSON.stringify({
    upgrades: Array.from({ length: count }, (_, index) => ({
      mentionSpan: ROWS[index % ROWS.length],
      discriminator: `row ${index + 1}`,
      distinguishedBy: index === 0 ? "" : `after row ${index}`,
      eligibility: "current",
      eligibilitySpan: null,
    })),
  });

/** One batched fill's reply: the piece's leaves for the first `count` ids. */
const fillReply = (part: 0 | 1, count: number): string =>
  JSON.stringify({
    upgrades: ROWS.slice(0, count).map((row, index) => ({
      instanceId: `upgrades-${index + 1}`,
      ...(part === 0
        ? { measure: env(row), cost: env((index + 1) * 100) }
        : { crew: env(`crew ${index + 1}`), hours: env(index + 1) }),
    })),
  });

const siteReply = (): string => JSON.stringify({ site: { siteName: env("the bungalow") } });

interface FillAttempts {
  fill1: number;
}

/**
 * The stub chat behind the anchor fixture: the inventory, the two batched
 * fills and the singleton group. `fill1FirstCount` makes the second piece's
 * FIRST attempt decide fewer rows — the trial's miscount — before its retry
 * answers every id.
 */
const anchorStubChat = (fill1FirstCount: number) => {
  const attempts: FillAttempts = { fill1: 0 };
  const chat = scriptedChat((request: ChatRequest) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "ribo-eval-upgrades-inventory") return rosterReply(ROWS.length);
    if (name === "ribo-eval-upgrades-fill-0-batched") return fillReply(0, ROWS.length);
    if (name === "ribo-eval-upgrades-fill-1-batched") {
      const count = attempts.fill1++ === 0 ? fill1FirstCount : ROWS.length;
      return fillReply(1, count);
    }
    if (name === "ribo-eval-site") return siteReply();
    throw new Error(`unexpected request: ${name}`);
  });
  return chat;
};

/** The per-group call count the inspect report reads, under the test's caps. */
const callsFor = () => {
  const corpus = loadCorpus(FIXTURE_ANCHOR_CORPUS);
  return describeCalls(describeExtraction({ schema: corpus.schema, ...CAPS }), CAPS);
};

test("an estimate over a partitioned collection counts the inventory call", () => {
  const corpus = loadCorpus(FIXTURE_ANCHOR_CORPUS);
  const report = callsFor();
  expect(report.perGroup).not.toBeNull();

  const estimate = estimateOf(corpus);
  const rung = estimate.arms[0]?.rungs[0];
  // Two batched fills plus the one inventory call, plus the singleton's call.
  expect(rung?.calls).toBe(4);
  expect(rung?.calls).toBe(report.perGroup);
});

/** The spend estimate for a per-group arm over the given corpus, under the test's caps. */
const estimateOf = (corpus: LoadedCorpus) =>
  estimateSpend({
    corpus,
    arms: [{ strategies: ["per-group"], model: "ribo-test", splitCaps: CAPS }],
    backend: "openai-compatible",
    model: "ribo-test",
  });

test("a stub run's actual calls never exceed the bound", async () => {
  const corpus = loadCorpus(FIXTURE_ANCHOR_CORPUS);
  const estimate = estimateOf(corpus);
  const bound = estimate.callsPerCase * estimate.caseCount;

  const chat = anchorStubChat(ROWS.length);
  const results = await runEval(corpus, chat, {
    strategies: ["per-group"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  const metered = results.reduce((total, entry) => total + (entry.usage?.calls ?? 0), 0);
  expect(results.every((entry) => entry.status === "extracted")).toBe(true);
  expect(chat.calls.length).toBeLessThanOrEqual(bound);
  expect(metered).toBeLessThanOrEqual(bound);
});

test("the estimate's prompt bound covers the inventory and batched-fill prompts", async () => {
  const corpus = loadCorpus(FIXTURE_ANCHOR_CORPUS);
  const estimate = estimateOf(corpus);
  const promptTokensPerCall = estimate.arms[0]?.promptTokensPerCall ?? 0;
  const chars = promptTokensPerCall * 4; // CHARS_PER_TOKEN

  const chat = anchorStubChat(ROWS.length);
  await runEval(corpus, chat, {
    strategies: ["per-group"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  // Every request the run actually sent — the inventory and the batched fills
  // included — is inside the per-call prompt bound.
  for (const request of chat.calls) {
    const size =
      request.messages.reduce((total, message) => total + message.content.length + 8, 0) +
      JSON.stringify(request.responseFormat.json_schema.schema).length;
    expect(size, `request "${request.responseFormat.json_schema.name}"`).toBeLessThanOrEqual(chars);
  }
  // And the bound is not vacuous: the measurement is taken over the run's own
  // target, where the anchor's calls are in scope.
  const { target } = buildEvalTarget(
    corpus.schema,
    corpus.manifest.prompt,
    corpus.manifest.name,
    CAPS,
    ["per-group"],
  );
  expect(
    measurePromptChars(
      {
        target,
        groups: [],
        groupInstructions: () => corpus.manifest.prompt.instructions,
        transcript: "x".repeat(200),
        splitCaps: CAPS,
      },
      ["per-group"],
    ),
  ).toBeGreaterThan(0);
});

test("the trial's rows-vs-rows miscount now scores every case", async () => {
  const corpus = loadCorpus(FIXTURE_ANCHOR_CORPUS);
  // First fill attempt decides fewer rows than the roster listed — the trial
  // shape that used to fail the merge — and the retry answers every id.
  const chat = anchorStubChat(2);
  const results = await runEval(corpus, chat, {
    strategies: ["per-group"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  expect(results).toHaveLength(1);
  const result = results[0]!;
  expect(result.status).toBe("extracted");
  const fields = result.fields as Record<string, unknown>;
  const upgrades = (fields["upgrades"] ?? []) as readonly Record<string, unknown>[];
  expect(upgrades).toHaveLength(ROWS.length);
  // The rows are placed by roster id, in roster order — the retried piece's
  // fields land on the rows the roster named, not on arrival-order slots.
  expect(upgrades.map((row) => (row["measure"] as { value: string }).value)).toEqual(ROWS);
  expect(upgrades.map((row) => (row["crew"] as { value: string }).value)).toEqual(
    ROWS.map((_, index) => `crew ${index + 1}`),
  );

  // The retried attempt's extra call is metered, and the run still scores.
  const score = scoreEvalRun(corpus, results);
  const verdicts = Object.values(score.cases[0]?.cells ?? {}).map((cell) => cell.verdict);
  expect(verdicts).not.toContain("wrong");
  expect(verdicts).not.toContain("hallucinated");
});

test(`a roster over the instance cap of ${PER_GROUP_ANCHOR_INSTANCE_CAP} refuses the case, naming the cap and the count`, async () => {
  const corpus = loadCorpus(FIXTURE_ANCHOR_CORPUS);
  const overCap = PER_GROUP_ANCHOR_INSTANCE_CAP + 1;
  const chat = scriptedChat((request: ChatRequest) => {
    const name = request.responseFormat.json_schema.name;
    if (name === "ribo-eval-upgrades-inventory") return rosterReply(overCap);
    if (name === "ribo-eval-site") return siteReply();
    throw new Error(`unexpected request: ${name}`);
  });

  const results = await runEval(corpus, chat, {
    strategies: ["per-group"],
    model: "ribo-test",
    splitCaps: CAPS,
  });

  expect(results[0]?.status).toBe("failed");
  expect(results[0]?.error).toContain(String(overCap));
  expect(results[0]?.error).toContain(`cap of ${PER_GROUP_ANCHOR_INSTANCE_CAP}`);
});
