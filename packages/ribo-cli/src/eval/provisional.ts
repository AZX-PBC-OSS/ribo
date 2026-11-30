/**
 * @file The provisional rate: what the run's accuracy over all would read if
 * every pending proposal were accepted (ADR 0056).
 *
 * A trial's headline rate hides its pending cells — they score unscorable,
 * and a case with dozens of proposed absences reads as a rate over the few
 * cells a reviewer happened to finish. The provisional figure closes that
 * gap the only honest way a number can: the same scorer, the same results,
 * over the same cases with every pending proposal's review flipped to
 * confirmed — the exact state a reviewer's blanket acceptance would create.
 * It is printed beside the reviewed rates and persisted on the record,
 * always labelled provisional, and it never replaces them: the reviewed
 * rates remain the measurement.
 *
 * The flip reuses the scorer — no second judging rule — and the scorer's
 * purity makes the figure a pure function of its inputs.
 */
import type { CorpusCase } from "../corpus.js";
import type { LoadedCorpus } from "../corpus.js";
import { scoreEvalOverSchema, scoreEvalRun } from "./score.js";
import type { EvalSchemaScore, ScoreCase } from "./score.js";
import type { EvalScoreTotals } from "./score-types.js";
import type { EvalCaseResult } from "./types.js";

/**
 * The cases with every pending proposal's review flipped to confirmed — the
 * proposal blocks ride through untouched, exactly as a reviewer's confirm
 * leaves them.
 * @param cases - The cases to flip.
 * @returns The cases as a blanket acceptance would make them.
 */
export function pendingConfirmedCases(cases: readonly ScoreCase[]): readonly ScoreCase[] {
  const flip = (expected: CorpusCase["expected"]): CorpusCase["expected"] =>
    Object.fromEntries(
      Object.entries(expected).map(([path, entry]) => [
        path,
        entry.review === "pending" ? { ...entry, review: "confirmed" } : entry,
      ]),
    );
  return cases.map((entry) => ({ ...entry, expected: flip(entry.expected) }));
}

/**
 * The provisional totals over the internal seam: the run rescored as if
 * every pending proposal were accepted.
 * @param score - The schema, the cases and the run's results.
 * @returns The provisional totals.
 */
export function provisionalTotalsOverSchema(score: EvalSchemaScore): EvalScoreTotals {
  return scoreEvalOverSchema({
    schema: score.schema,
    cases: pendingConfirmedCases(score.cases),
    results: score.results,
    ...(score.scoring === undefined ? {} : { scoring: score.scoring }),
  }).totals;
}

/**
 * The corpus with every pending proposal's review flipped to confirmed.
 * @param corpus - The loaded corpus.
 * @returns The corpus as a blanket acceptance would make it.
 */
export function pendingConfirmedCorpus(corpus: LoadedCorpus): LoadedCorpus {
  return {
    ...corpus,
    cases: pendingConfirmedCases(corpus.cases).map((flipped, index) => ({
      ...corpus.cases[index]!,
      expected: flipped.expected,
    })),
  };
}

/**
 * The provisional totals: the run rescored as if every pending proposal were
 * accepted. Judged and correct counts move; the reviewed totals never do.
 * @param corpus - The loaded corpus the run measured.
 * @param results - The run's results, one per case.
 * @returns The provisional totals.
 */
export function provisionalTotals(
  corpus: LoadedCorpus,
  results: readonly EvalCaseResult[],
): EvalScoreTotals {
  return scoreEvalRun(pendingConfirmedCorpus(corpus), results).totals;
}

/**
 * The provisional accuracy over all, or undefined when the corpus holds no
 * pending proposal — nothing is provisional about a fully reviewed run.
 * @param corpus - The loaded corpus the run measured.
 * @param results - The run's results, one per case.
 * @returns The rate, or undefined when there is nothing pending.
 */
export function provisionalAccuracyOverAll(
  corpus: LoadedCorpus,
  results: readonly EvalCaseResult[],
): number | null | undefined {
  const pending = corpus.cases.some((entry) =>
    Object.values(entry.expected).some((leaf) => leaf.review === "pending"),
  );
  if (!pending) return undefined;
  return provisionalTotals(corpus, results).accuracyOverAll;
}
