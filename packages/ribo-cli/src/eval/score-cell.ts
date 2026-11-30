/**
 * @file One scalar cell's verdict: what the corpus expected, what the run
 * produced, and the verdicts that follow.
 *
 * The rules are the design's own:
 *
 * - asserted and the expected value (or one of the leaf's alternatives) —
 *   `correct`;
 * - asserted and a different value — `wrong`;
 * - asserted and no value — `missed`;
 * - declared-absent and no value — `correct`, unless the case failed: a
 *   failure said nothing, so its silence on an absent leaf is not a chosen
 *   abstention — `missed`, and no credit;
 * - declared-absent and a value — `hallucinated`;
 * - unmentioned, or an expectation the schema cannot hold — `unscorable`,
 *   with the reason;
 * - a pending proposal — unscorable with the reason, whatever the run
 *   produced: an unreviewed answer is never a measurement (R5, ADR 0049);
 * - a manifest-declared free-text leaf — presence only: a value where one is
 *   expected is `answered`, never `wrong` (no wording judgement).
 *
 * A leaf under a collection is judged per row instead — `score-rows.ts` — so
 * this module judges scalar leaves only.
 *
 * A cell's expectation comes from the corpus's own precedence rule
 * (`resolveExpectation`), never from a second implementation of it, and an
 * enum's members come from the schema's own inventory entry, never from a
 * hand-kept list.
 */
import type { LeafInventoryEntry } from "@azx/ribo-core";

import type { ResolvedExpectation } from "../corpus.js";
import { sameAnswer, sameAnswerUnderRules } from "./score-bridge.js";
import type { EvalCell, EvalCellReview, EvalScoringRules } from "./score-types.js";
import type { EvalJsonValue } from "./types.js";

/**
 * A value as JSON: the corpus's own values, which the loader parsed from a
 * JSON file, carried through without inventing members.
 * @param value - The value to convert.
 * @returns The value as JSON.
 * @category Eval
 */
export const toJsonValue = (value: unknown): EvalJsonValue => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((member) => toJsonValue(member));
  if (typeof value === "object") {
    const out: Record<string, EvalJsonValue> = {};
    for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
      out[key] = toJsonValue(member);
    }
    return out;
  }
  return null;
};

/**
 * Can this expectation be compared to what the schema allows?
 *
 * An enum's or a literal's members come from the schema, so an expectation
 * naming no member the schema declares cannot be compared at all: the cell
 * is unscorable, with the reason, rather than a quiet wrong.
 * @param leaf - The leaf's inventory entry.
 * @param expectation - The expectation.
 * @returns Whether the expectation is comparable.
 * @category Eval
 */
export const isComparable = (
  leaf: LeafInventoryEntry,
  expectation: { readonly value: unknown; readonly alternatives: readonly unknown[] },
): boolean => {
  if (leaf.kind !== "enum" && leaf.kind !== "literal") return true;
  const members = leaf.values ?? [];
  if (members.length === 0) return true;
  const candidates = [expectation.value, ...expectation.alternatives];
  return candidates.some((candidate) => members.some((member) => sameAnswer(candidate, member)));
};

/**
 * A review provenance as the cell's optional member: absent when there is
 * none, so a default-resolved cell carries no empty shell.
 * @param review - The review provenance, if any.
 * @returns The member's spread, empty when there is none.
 * @category Eval
 */
export const reviewMember = (
  review: EvalCellReview | undefined,
): { readonly review?: EvalCellReview } => (review === undefined ? {} : { review });

/**
 * The cell's review provenance, when it carries one: an explicit entry's
 * class and, for a proposal-bearing entry, the proposer. A covering default
 * carries no class — a judged default cell counts as hand-written wherever
 * a summary needs one.
 * @param expectation - The resolved expectation.
 * @returns The review provenance, or undefined when the cell carries none.
 * @category Eval
 */
export const reviewOf = (expectation: ResolvedExpectation): EvalCellReview | undefined => {
  // The `in` narrow, not an `origin` comparison: the unmentioned variant's
  // `origin` includes "explicit", so only the presence of the class itself
  // picks the variants that carry one.
  if (!("reviewClass" in expectation)) return undefined;
  return {
    class: expectation.reviewClass,
    ...(expectation.proposerBackend === undefined
      ? {}
      : { proposerBackend: expectation.proposerBackend }),
    ...(expectation.proposerModel === undefined
      ? {}
      : { proposerModel: expectation.proposerModel }),
  };
};

/**
 * Judge one scalar cell.
 * @param params - The leaf, the resolved expectation, what the run produced,
 * and whether the case failed.
 * @returns The cell.
 * @category Eval
 */
export function judgeLeaf(params: {
  readonly leaf: LeafInventoryEntry;
  readonly expectation: ResolvedExpectation;
  readonly produced: readonly EvalJsonValue[];
  /**
   * Whether the case's extraction failed. A failed case SAID nothing, so its
   * silence on a declared-absent leaf earns no credit: no value is `missed`,
   * not `correct`. An extracted case is unaffected.
   */
  readonly caseFailed?: boolean;
  /**
   * Whether the corpus is proposal-bearing. Only a proposal-bearing corpus's
   * cells carry the `review` member, so a proposal-free corpus's cells — and
   * the records that persist them — stay byte-identical to the format's
   * earlier output (D10).
   */
  readonly withReview?: boolean;
  /** The corpus's scoring rules; defaults when the manifest declares no block. */
  readonly rules?: EvalScoringRules;
}): EvalCell {
  const { leaf, expectation } = params;
  const rules = params.rules;
  const freeText = rules?.freeText.includes(leaf.path) === true;
  const value = params.produced[0];
  const base = {
    expected: expectation.status === "asserted" ? toJsonValue(expectation.value) : null,
    got: value ?? null,
    origin: expectation.origin,
    ...(freeText ? { freeText: true as const } : {}),
    ...(expectation.status === "unmentioned" || expectation.sourceSpan === undefined
      ? {}
      : { sourceSpan: expectation.sourceSpan }),
    ...(params.withReview === true ? reviewMember(reviewOf(expectation)) : {}),
  };

  if (expectation.status === "unmentioned") {
    return { ...base, verdict: "unscorable", reason: "unmentioned" };
  }
  if (expectation.origin === "explicit" && expectation.reviewClass === "pending") {
    // The cell still carries the proposed value and what the run produced,
    // labelled with the reason — a reader sees what WOULD have been judged.
    return { ...base, verdict: "unscorable", reason: "unreviewed-proposal" };
  }
  // Free text is presence-only: wording is never judged. A value where one
  // is expected is answered (never wrong); the absence rules stand.
  if (freeText) {
    if (expectation.status === "declared-absent") {
      if (value !== undefined) return { ...base, verdict: "hallucinated" };
      return { ...base, verdict: params.caseFailed === true ? "missed" : "correct" };
    }
    return { ...base, verdict: value === undefined ? "missed" : "answered" };
  }
  if (expectation.status === "declared-absent") {
    if (value !== undefined) return { ...base, verdict: "hallucinated" };
    // A failed case never chose silence: its absent leaves are missed, not
    // correct, so a run that produced nothing earns nothing.
    return { ...base, verdict: params.caseFailed === true ? "missed" : "correct" };
  }
  if (!isComparable(leaf, expectation)) {
    return { ...base, verdict: "unscorable", reason: "incomparable-expectation" };
  }
  if (value === undefined) return { ...base, verdict: "missed" };
  const dateOrder = rules?.dateOrder ?? "month-first";
  const matches = (expected: unknown): boolean =>
    sameAnswerUnderRules(value, expected, leaf, dateOrder);
  const matched =
    matches(expectation.value) ||
    expectation.alternatives.some((alternative) => matches(alternative));
  return { ...base, verdict: matched ? "correct" : "wrong" };
}
