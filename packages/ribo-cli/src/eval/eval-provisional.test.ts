/**
 * @file The provisional rate (ADR 0056): a run rescored as if every pending
 * proposal were accepted, beside the reviewed totals it must never change.
 *
 * The runs are driven over the stub chat — no model, no network, no
 * credential — and the blanket acceptance the provisional figure models is
 * performed independently, by flipping the pending entries in a copied
 * corpus's case file and rescoring. The figure is correct only when it
 * equals that independent rescore's rate, and the reviewed totals it sits
 * beside must never move.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { loadCorpus } from "../corpus/loader.js";
import { editJson, corpusWithoutDocuments, removeTemporaries } from "./test-support/corpus.js";
import { recordOverCorpus } from "./test-support/record.js";
import { EVAL_RUN_RECORD_CONTRACT_VERSION, EvalRunRecordSchema } from "./record-schema.js";
import { provisionalTotals } from "./provisional.js";
import { scoreEvalRun } from "./score.js";
import type { EvalSettings } from "./types.js";

afterEach(() => {
  removeTemporaries();
});

/** The settings every suite here runs under. */
const settings: EvalSettings = { strategies: ["single-shot"], model: "ribo-test" };

/**
 * Make every case of a copied corpus hold one pending proposal beside its
 * judged entries: the model's answer, never reviewed, on the serial leaf.
 * @param dir - The copied corpus's directory.
 */
const addPendingProposal = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    editJson(join(dir, entry.name, "case.json"), (document) => {
      const expected = document["expected"] as Record<string, Record<string, unknown>>;
      const inputs = document["inputs"] as readonly { file: string }[];
      expected["frame.serial"] = {
        status: "asserted",
        value: "BW-4471",
        proposal: {
          status: "asserted",
          value: "BW-4471",
          evidence: { quote: "serial number BW-4471", input: inputs[0]!.file },
          backend: "stub-backend",
          model: "stub-model",
          proposedAt: "2026-11-13T09:00:00.000Z",
        },
        review: "pending",
      };
    });
  }
};

/**
 * Flip every pending entry of every case to confirmed — the blanket
 * acceptance the provisional figure models, written the way a reviewer's
 * own blanket accept would.
 * @param dir - The corpus directory to rewrite in place.
 */
const acceptEveryPending = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    editJson(join(dir, entry.name, "case.json"), (document) => {
      const expected = document["expected"] as Record<string, Record<string, unknown>>;
      for (const [path, leaf] of Object.entries(expected)) {
        if (leaf["review"] === "pending") expected[path] = { ...leaf, review: "confirmed" };
      }
    });
  }
};

test("the provisional figure equals the rate over a blanket acceptance, and the reviewed totals stand", async () => {
  const dir = corpusWithoutDocuments();
  addPendingProposal(dir);
  const corpus = loadCorpus(dir);
  const run = await recordOverCorpus(dir, settings);
  const reviewed = scoreEvalRun(corpus, run.results);

  // Reviewed: the pending cells score unscorable and stay out of the rates.
  const pendingCount = corpus.cases.reduce(
    (sum, entry) =>
      sum + Object.values(entry.expected).filter((leaf) => leaf.review === "pending").length,
    0,
  );
  expect(pendingCount).toBe(2);
  expect(reviewed.totals.unscorable).toBeGreaterThan(0);
  expect(reviewed.totals.judged).toBe(run.record.totals.judged);
  expect(reviewed.totals.accuracyOverAll).toBe(run.record.totals.accuracyOverAll);

  // The independent blanket acceptance: flip the entries in the corpus file
  // itself, reload, rescore the SAME results.
  acceptEveryPending(dir);
  const accepted = scoreEvalRun(loadCorpus(dir), run.results);
  expect(accepted.totals.unscorable).toBe(reviewed.totals.unscorable - pendingCount);
  expect(accepted.totals.judged).toBe(reviewed.totals.judged + pendingCount);

  const provisional = provisionalTotals(corpus, run.results);
  expect(provisional.judged).toBe(accepted.totals.judged);
  expect(provisional.accuracyOverAll).toBe(accepted.totals.accuracyOverAll);

  // The reviewed totals are untouched by computing the provisional ones.
  expect(reviewed.totals).toEqual(run.record.totals);
});

test("the record persists the provisional figure, labelled, and round-trips through the schema", async () => {
  const dir = corpusWithoutDocuments();
  addPendingProposal(dir);
  const run = await recordOverCorpus(dir, settings);

  expect(run.record.contractVersion).toBe(EVAL_RUN_RECORD_CONTRACT_VERSION);
  expect(run.record.provisional).toBeDefined();
  expect(run.record.provisional!.accuracyOverAll).toBe(
    provisionalTotals(run.corpus, run.results).accuracyOverAll,
  );
  const document = JSON.parse(JSON.stringify({ ...run.record, history: [] })) as unknown;
  expect(EvalRunRecordSchema.parse(document)).toEqual({ ...run.record, history: [] });
});

test("a fully reviewed corpus records no provisional figure", async () => {
  const run = await recordOverCorpus(corpusWithoutDocuments(), settings);
  expect(run.record.provisional).toBeUndefined();
});
