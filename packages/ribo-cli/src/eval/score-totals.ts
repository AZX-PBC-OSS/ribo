/**
 * @file The run's totals: the cell counts and the rates.
 *
 * The rates answer different questions, and each of them reads as a
 * contradiction when another is missing — so they are computed together and
 * always travel together:
 *
 * - the answer rate — of the judged cells, the fraction where the run produced
 *   a value at all: coverage;
 * - the accuracy over answered — of the cells where the run produced a value,
 *   the fraction that were correct: the quality of what was said;
 * - the accuracy over all — of the judged cells, the fraction that were
 *   correct: the quality of the whole run.
 *
 * A rate is null when its denominator is zero. Never NaN, never absent.
 */
import type { EvalScoreTotals, ScoredCase } from "./score-types.js";
import { evalCellJudgements } from "./score-types.js";

/**
 * A rate, or null when its denominator is zero.
 * @param numerator - The numerator.
 * @param denominator - The denominator.
 * @returns The rate, or null when there is nothing to divide.
 */
const rate = (numerator: number, denominator: number): number | null =>
  denominator === 0 ? null : numerator / denominator;

/**
 * Count the run's cells and compute its rates.
 *
 * A collection leaf's cell carries one verdict per row, and the totals count
 * the rows — a near-perfect list must score near-perfectly, not as one wrong
 * cell. Every other cell counts itself.
 * @param cases - The scored cases.
 * @returns The run's totals.
 * @category Eval
 */
export function computeTotals(cases: readonly ScoredCase[]): EvalScoreTotals {
  let correct = 0;
  let wrong = 0;
  let missed = 0;
  let hallucinated = 0;
  let unscorable = 0;
  let answered = 0;
  let correctAnswered = 0;
  let freeText = 0;
  let accuracyJudged = 0;
  let accuracyAnswered = 0;
  for (const entry of cases) {
    for (const cell of Object.values(entry.cells)) {
      // A free-text cell's judgements count once, in their own total: they
      // keep the judged/answered/answer-rate denominators company but never
      // enter an accuracy numerator or denominator — presence is not wording.
      const presenceOnly = cell.freeText === true;
      for (const judgement of evalCellJudgements(cell)) {
        if (judgement.verdict === "unscorable") {
          unscorable += 1;
          continue;
        }
        if (presenceOnly) {
          freeText += 1;
        } else {
          accuracyJudged += 1;
          if (judgement.verdict === "correct") {
            correct += 1;
            // The accuracy over what was said counts the correct cells AMONG
            // the answered ones: a correct cell that abstained (a
            // declared-absent leaf the run left alone) is correct, but it was
            // never said.
            if (judgement.got !== null) correctAnswered += 1;
          } else if (judgement.verdict === "wrong") wrong += 1;
          else if (judgement.verdict === "missed") missed += 1;
          else hallucinated += 1;
        }
        if (judgement.got === null) continue;
        answered += 1;
        if (!presenceOnly) accuracyAnswered += 1;
      }
    }
  }
  const judged = correct + wrong + missed + hallucinated + freeText;
  return {
    cases: cases.length,
    correct,
    wrong,
    missed,
    hallucinated,
    unscorable,
    judged,
    answered,
    freeText,
    answerRate: rate(answered, judged),
    accuracyOverAnswered: rate(correctAnswered, accuracyAnswered),
    accuracyOverAll: rate(correct, accuracyJudged),
  };
}
