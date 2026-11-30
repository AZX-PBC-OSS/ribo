/**
 * @file The scorer's vocabulary and its data shapes: the verdict vocabulary,
 * the reasons a cell is unscorable, and the score the scorer returns.
 *
 * The verdict vocabulary is a runtime constant, not a type alone, so a
 * consumer — the records ticket's persisted schema — can parse a cell against
 * the same list the scorer wrote, the pattern the old Snugg record's
 * `CELL_VERDICTS` set.
 *
 * Everything here is plain JSON-able data — string verdicts, numbers, nulls,
 * plain objects and arrays. A record persists the score verbatim, so nothing
 * in it may be a class, a date or a function.
 */
import type { ExpectationReviewClass } from "../corpus.js";
import type { EvalJsonValue } from "./types.js";

/**
 * The verdicts a cell can carry.
 *
 * `unscorable` covers what the ticket's own wording leaves out: a leaf the
 * corpus says nothing about, and a leaf whose expectation cannot be compared
 * to what the schema allows, are neither right nor wrong.
 * @category Eval
 */
export const EVAL_VERDICTS = [
  "correct",
  "wrong",
  "missed",
  "hallucinated",
  "answered",
  "unscorable",
] as const;

/**
 * One verdict.
 * @category Eval
 */
export type EvalVerdict = (typeof EVAL_VERDICTS)[number];

/**
 * The verdicts one row of a collection leaf can carry. A row is never
 * unscorable: unscorability is a property of the leaf's expectation, which
 * the cell already carries. `answered` is the free-text presence verdict —
 * the row produced a value where one was expected, wording aside.
 * @category Eval
 */
export const EVAL_ROW_VERDICTS = [
  "correct",
  "wrong",
  "missed",
  "hallucinated",
  "answered",
] as const;

/**
 * One row verdict.
 * @category Eval
 */
export type EvalRowVerdict = (typeof EVAL_ROW_VERDICTS)[number];

/**
 * One row's verdict for one collection leaf: the expected value the leaf
 * asserts at that row's ordinal (null for an extra row, one the corpus never
 * mentioned) beside the value the row produced for the leaf (null when the
 * row abstains or the row is missed outright).
 * @category Eval
 */
export interface EvalRowJudgement {
  /** The row's verdict. */
  readonly verdict: EvalRowVerdict;
  /** The leaf's expected value at this row, or null for an extra row. */
  readonly expected: EvalJsonValue | null;
  /** The value the row produced for the leaf, or null when it abstains. */
  readonly got: EvalJsonValue | null;
}

/**
 * The reasons a cell is unscorable.
 *
 * `unmentioned` is the design's own word for a leaf the corpus says nothing
 * about; `incomparable-expectation` names the case where the corpus expects
 * a value the schema cannot hold; `unreviewed-proposal` names a pending
 * proposal — an unreviewed model answer is never a measurement (R5).
 * @category Eval
 */
export const EVAL_UNSCORABLE_REASONS = [
  "unmentioned",
  "incomparable-expectation",
  "unreviewed-proposal",
] as const;

/**
 * Why a cell is unscorable.
 * @category Eval
 */
export type EvalUnscorableReason = (typeof EVAL_UNSCORABLE_REASONS)[number];

/**
 * Where a cell's expectation came from: an explicit entry, a covering
 * default, or nothing at all.
 *
 * A blanket statement and a per-leaf statement are different claims about the
 * same leaf, and a reader of a record is owed the difference.
 * @category Eval
 */
export type EvalCellOrigin = "explicit" | "default" | "none";

/**
 * A cell's review provenance: how its explicit entry's answer came to be
 * what it is, and — when the entry carries a proposal — who proposed it
 * (R8). A cell judged from a covering default carries no `review` member:
 * a default is the corpus's own blanket claim, and a judged default cell
 * counts as hand-written wherever a summary needs a class for it.
 * @category Eval
 */
export interface EvalCellReview {
  /** How the entry's answer came to be what it is. */
  readonly class: ExpectationReviewClass;
  /** The proposal's backend, when the entry carries a proposal. */
  readonly proposerBackend?: string;
  /** The proposal's model, when the entry carries a proposal. */
  readonly proposerModel?: string;
}

/**
 * One scored cell: one leaf of one case.
 *
 * The cell carries what it judged — the verdict — beside what it judged it
 * from: the expectation, the value the run produced, the corpus's own source
 * span (carried, never scored) and where the expectation came from.
 * @category Eval
 */
export interface EvalCell {
  /** The verdict the cell carries. */
  readonly verdict: EvalVerdict;
  /** The expectation's value as JSON, or null when the corpus declared absence or said nothing. */
  readonly expected: EvalJsonValue | null;
  /** The value the run produced as JSON, or null when the run produced nothing. */
  readonly got: EvalJsonValue | null;
  /** The corpus's verbatim span, when it recorded one. Carried, never scored. */
  readonly sourceSpan?: string;
  /** Where the expectation came from. */
  readonly origin: EvalCellOrigin;
  /**
   * The review provenance, when the corpus is proposal-bearing and the
   * expectation is an explicit entry. A corpus holding no proposal carries
   * no `review` member at all, so its records stay byte-identical to the
   * format's earlier output (D10).
   */
  readonly review?: EvalCellReview;
  /** Why the cell is unscorable. Present exactly when the verdict is `unscorable`. */
  readonly reason?: EvalUnscorableReason;
  /**
   * The per-row verdicts, present exactly when the leaf lives under a
   * collection and the cell is judged. Rows are the leaf's share of its
   * collection's one shared alignment: expected rows in the collection's
   * ordinal order (only the ordinals this leaf's expectation mentions), then
   * extra produced rows in produced order. The totals count the rows, not
   * the cell, so an empty `rows` never stands in for the cell.
   */
  readonly rows?: readonly EvalRowJudgement[];
  /**
   * True when the leaf is a manifest-declared free-text leaf: its cell is
   * judged on presence only — `answered` where one is expected, never
   * `wrong` — and counts in its own total, never in accuracy. Written only
   * for such leaves, so a corpus with no free-text declarations writes no
   * member and its cells stay byte-identical.
   */
  readonly freeText?: true;
}

/**
 * The verdicts a cell contributes to the totals: its per-row judgements when
 * it carries them, the cell itself otherwise. A cell whose `rows` is present
 * but empty contributes its aggregate verdict alone — the totals never read
 * an empty list as zero.
 * @param cell - The scored cell.
 * @returns One verdict holder per row, or the cell itself.
 * @category Eval
 */
export function evalCellJudgements(
  cell: EvalCell,
): readonly { readonly verdict: EvalVerdict; readonly got: EvalJsonValue | null }[] {
  if (cell.rows !== undefined && cell.rows.length > 0) return cell.rows;
  return [{ verdict: cell.verdict, got: cell.got }];
}

/**
 * One scored case: every leaf of the corpus's schema, judged.
 *
 * The cell map is dense: a case that said nothing about a leaf still has a
 * cell for it, so a record's grid never has a hole to explain.
 * @category Eval
 */
export interface ScoredCase {
  /** The case's id. */
  readonly caseId: string;
  /** Whether the run extracted the case or failed on it. */
  readonly status: "extracted" | "failed";
  /** The failure's message, on a failed case. */
  readonly error?: string;
  /** One cell per leaf path, dense. */
  readonly cells: Readonly<Record<string, EvalCell>>;
}

/**
 * The run-level totals: the cell counts and the rates.
 *
 * The rates are always present together — answer rate, accuracy over answered
 * and accuracy over all — because each of them reads as a contradiction when
 * another is missing. Each is null when its denominator is zero: never NaN,
 * never absent.
 * @category Eval
 */
export interface EvalScoreTotals {
  /** The number of scored cases. */
  readonly cases: number;
  /** The cells judged correct. */
  readonly correct: number;
  /** The cells judged wrong. */
  readonly wrong: number;
  /** The cells judged missed. */
  readonly missed: number;
  /** The cells judged hallucinated. */
  readonly hallucinated: number;
  /** The cells that could not be judged. */
  readonly unscorable: number;
  /** The judged cells — every cell that is not unscorable. */
  readonly judged: number;
  /** The judged cells where the run produced a value. */
  readonly answered: number;
  /** The judged free-text judgements — presence-only, counted here and never in accuracy. */
  readonly freeText: number;
  /** Coverage: answered over judged. Null when nothing was judged. */
  readonly answerRate: number | null;
  /** Quality of what was said: correct over answered. Null when nothing was answered. */
  readonly accuracyOverAnswered: number | null;
  /** Quality of the whole run: correct over judged. Null when nothing was judged. */
  readonly accuracyOverAll: number | null;
}

/**
 * The scoring rules a corpus declares: how its leaves are judged, beyond the
 * schema. Both members default — `dateOrder` to `"month-first"`, `freeText`
 * to empty — so a corpus with no manifest block scores under the default
 * rules.
 * @category Eval
 */
export interface EvalScoringRules {
  /** The order numeric slash dates read in on a `format: "date"` leaf. */
  readonly dateOrder: "month-first" | "day-first";
  /** The leaf paths judged on presence only. */
  readonly freeText: readonly string[];
}

/** The default rules: month-first dates and no free-text leaves. */
export const DEFAULT_SCORING_RULES: EvalScoringRules = {
  dateOrder: "month-first",
  freeText: [],
};

/** The scoring rules a corpus's manifest declares, defaults filled in. */
export const scoringRulesOf = (
  scoring:
    | {
        readonly dateOrder?: "month-first" | "day-first";
        readonly freeText?: readonly string[];
      }
    | undefined,
): EvalScoringRules => ({
  dateOrder: scoring?.dateOrder ?? DEFAULT_SCORING_RULES.dateOrder,
  freeText: scoring?.freeText ?? DEFAULT_SCORING_RULES.freeText,
});

/**
 * A scored run: the leaf set, one scored case per corpus case, and the
 * run-level totals.
 * @category Eval
 */
export interface EvalScore {
  /** The scoring leaf set, in the field inventory's order. */
  readonly leafPaths: readonly string[];
  /** One entry per corpus case, in the corpus's case order. */
  readonly cases: readonly ScoredCase[];
  /** The run-level totals. */
  readonly totals: EvalScoreTotals;
}
