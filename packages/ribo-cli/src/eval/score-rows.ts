/**
 * @file Row-aligned collection scoring: the one alignment a collection's
 * rows share, and the per-row verdicts each of its leaves takes.
 *
 * The rule (ADR 0055): a collection's expected rows are the ordinals its
 * leaves mention, and its produced rows are the run's instances. The two are
 * aligned ONCE per collection — paired to maximise agreeing leaf values under
 * the bridge, deterministically, ties broken by order — and every leaf then
 * takes one verdict per row: a matched row is correct or wrong; an expected
 * row with no partner is missed; a produced row with no partner is
 * hallucinated for each leaf it fills; an ordinal a leaf's expectation does
 * not mention judges that leaf not at all. Nested collections align level by
 * level, inside each aligned outer row.
 *
 * The alignment is a maximum-weight bipartite matching solved exactly by
 * dynamic programming over the expected rows while the produced list stays
 * small; past that bound the state space is not worth its answer, and a
 * deterministic greedy (best pair first, ties by order) takes over.
 */
import { childPath, stripOptionalNullable, unwrapFieldEnvelopes } from "@azx/ribo-core";
import type { LeafInventoryEntry } from "@azx/ribo-core";
import { z } from "zod";

import type { ResolvedExpectation } from "../corpus.js";
import { toJsonValue } from "./score-cell.js";
import { isComparable, reviewMember, reviewOf } from "./score-cell.js";
import { nodesAt, readProducedLeaf, valueOf } from "./score-fields.js";
import { sameAnswerUnderRules } from "./score-bridge.js";
import type { EvalCell, EvalRowJudgement, EvalScoringRules, EvalVerdict } from "./score-types.js";
import type { EvalJsonValue } from "./types.js";

/** The produced-list size past which the exact alignment DP is not worth its answer. */
const EXACT_ALIGNMENT_MAX_PRODUCED = 12;

/**
 * The collection structure a schema's arrays form: which leaves live under
 * which chain of arrays, and how the arrays nest. The walk mirrors the field
 * inventory's own — same envelope unwrapping, same optional/nullable
 * stripping, same array-of-objects transparency — so the two can never
 * disagree about what a collection is or where a leaf lives.
 * @category Eval
 */
export interface CollectionStructure {
  /** Every leaf's chain of enclosing arrays, outermost first. Empty for a scalar leaf. */
  readonly leafChains: ReadonlyMap<string, readonly string[]>;
  /** The arrays with no enclosing array — the alignment recursion's entry points. */
  readonly topLevelArrays: readonly string[];
  /** The arrays directly inside another array's element, keyed by the enclosing array. */
  readonly childArrays: ReadonlyMap<string, readonly string[]>;
  /** The leaves whose nearest enclosing array is the keyed array. */
  readonly directLeaves: ReadonlyMap<string, readonly string[]>;
  /** Every leaf under the keyed array, at any depth. */
  readonly leavesUnder: ReadonlyMap<string, readonly string[]>;
}

/**
 * Walk a schema and report its collection structure.
 * @param schema - The schema to walk, as the corpus loader converted it.
 * @returns The structure.
 * @category Eval
 */
export function collectionStructure(schema: z.ZodObject): CollectionStructure {
  const leafChains = new Map<string, string[]>();
  const childArrays = new Map<string, string[]>();
  const directLeaves = new Map<string, string[]>();
  const leavesUnder = new Map<string, string[]>();
  const topLevelArrays: string[] = [];

  const walk = (field: z.ZodType, path: string, chain: readonly string[]): void => {
    const stripped = stripOptionalNullable(field);
    if (stripped instanceof z.ZodObject) {
      for (const key of Object.keys(stripped.shape)) {
        walk(stripped.shape[key] as z.ZodType, childPath(path, key), chain);
      }
      return;
    }
    if (stripped instanceof z.ZodArray) {
      const element = stripOptionalNullable(stripped.element as z.ZodType);
      // The inventory walk refuses an array whose element is not an object
      // before scoring runs, so this walk never meets one to refuse.
      if (!(element instanceof z.ZodObject)) return;
      if (chain.length === 0) topLevelArrays.push(path);
      else {
        const parent = chain[chain.length - 1]!;
        childArrays.set(parent, [...(childArrays.get(parent) ?? []), path]);
      }
      for (const key of Object.keys(element.shape)) {
        walk(element.shape[key] as z.ZodType, childPath(path, key), [...chain, path]);
      }
      return;
    }
    if (chain.length === 0) return;
    const nearest = chain[chain.length - 1]!;
    leafChains.set(path, [...chain]);
    directLeaves.set(nearest, [...(directLeaves.get(nearest) ?? []), path]);
    for (const array of chain) {
      leavesUnder.set(array, [...(leavesUnder.get(array) ?? []), path]);
    }
  };

  walk(unwrapFieldEnvelopes(schema), "", []);
  return { leafChains, topLevelArrays, childArrays, directLeaves, leavesUnder };
}

/**
 * One collection level's alignment: which expected rows found a produced
 * partner, and which produced rows are extra.
 * @category Eval
 */
export interface RowAlignment {
  /** Per expected row, the paired produced row's index, or undefined when missed. */
  readonly pairedByExpected: readonly (number | undefined)[];
  /** The produced rows with no partner, in produced order. */
  readonly extraProduced: readonly number[];
}

/**
 * Is this value an ordinal-keyed row map — the form a collection leaf's
 * expectation is spelled in?
 * @param value - The value to test.
 * @returns The record when it is one.
 */
const ordinalKeyed = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length === 0 || !keys.every((key) => /^\d+$/u.test(key))) return undefined;
  return value as Record<string, unknown>;
};

/**
 * Descend a value by a chain of ordinals. An ordinal-keyed level steps by its
 * key; a single-value form speaks for ordinal 0 and for nothing else.
 * @param value - The value to descend.
 * @param ordinals - The ordinals, outermost first.
 * @returns The value at the chain, or undefined when it does not reach.
 */
const descend = (value: unknown, ordinals: readonly number[]): unknown => {
  let current: unknown = value;
  for (const ordinal of ordinals) {
    const keyed = ordinalKeyed(current);
    if (keyed !== undefined) {
      const next = keyed[String(ordinal)];
      if (next === undefined) return undefined;
      current = next;
    } else if (ordinal !== 0) {
      return undefined;
    }
  }
  return current;
};

/**
 * The ordinals a descended expectation value mentions, in ascending order.
 * @param value - The descended value.
 * @returns The ordinals.
 */
const mentionedOrdinals = (value: unknown): readonly number[] => {
  const keyed = ordinalKeyed(value);
  if (keyed === undefined) return [0];
  return Object.keys(keyed)
    .map(Number)
    .sort((left, right) => left - right);
};

/**
 * The produced instances one array path holds inside an enclosing row.
 * @param row - The enclosing row, or the run's root fields.
 * @param arrayPath - The array's dotted path from the root.
 * @returns The instances, in produced order.
 */
const instancesAt = (row: unknown, arrayPath: string): readonly unknown[] => {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return [];
  const nodes = nodesAt(row, arrayPath.split("."));
  const first = nodes[0];
  return Array.isArray(first) ? first : [];
};

/**
 * The value one leaf holds in one produced row, at the leaf's path relative
 * to the row's own collection.
 * @param row - The produced row.
 * @param relativePath - The leaf's dotted path, relative to the row.
 * @returns The value, or undefined when the row abstains.
 */
const leafValueIn = (row: unknown, relativePath: string): EvalJsonValue | undefined => {
  if (row === null || typeof row !== "object" || Array.isArray(row)) return undefined;
  for (const node of nodesAt(row, relativePath.split("."))) {
    const value = valueOf(node);
    if (value !== undefined) return value;
  }
  return undefined;
};

/** A leaf's path relative to its enclosing array's own path. */
const relativePath = (leafPath: string, arrayPath: string): string =>
  arrayPath === "" ? leafPath : leafPath.slice(arrayPath.length + 1);

/**
 * Does one produced value match a leaf's expectation at one row?
 * @param produced - The produced value.
 * @param expectation - The asserted expectation.
 * @param outerOrdinals - The enclosing rows' ordinals, outermost first.
 * @param ordinal - This row's ordinal.
 * @returns Whether the value matches the expectation or one of its alternatives.
 */
const producedMatches = (
  produced: EvalJsonValue,
  expectation: Extract<ResolvedExpectation, { status: "asserted" }>,
  outerOrdinals: readonly number[],
  ordinal: number,
  leaf: LeafInventoryEntry | undefined,
  rules: EvalScoringRules,
): boolean => {
  const expected = descend(expectation.value, [...outerOrdinals, ordinal]);
  if (expected !== undefined && sameAnswerUnderRules(produced, expected, leaf, rules.dateOrder)) {
    return true;
  }
  for (const alternative of expectation.alternatives) {
    const atOuter = descend(alternative, outerOrdinals);
    if (atOuter === undefined) continue;
    const keyed = ordinalKeyed(atOuter);
    const candidate = keyed === undefined ? atOuter : keyed[String(ordinal)];
    if (
      candidate !== undefined &&
      sameAnswerUnderRules(produced, candidate, leaf, rules.dateOrder)
    ) {
      return true;
    }
  }
  return false;
};

/**
 * Align two row lists: pair them to maximise total agreement, deterministically.
 * @param expectedCount - The number of expected rows.
 * @param producedCount - The number of produced rows.
 * @param agree - The agreement between an expected row and a produced row.
 * @returns The alignment.
 * @category Eval
 */
export function alignRows(
  expectedCount: number,
  producedCount: number,
  agree: (expected: number, produced: number) => number,
): RowAlignment {
  const unpaired = (): RowAlignment => ({
    pairedByExpected: Array.from({ length: expectedCount }, () => undefined),
    extraProduced: Array.from({ length: producedCount }, (_, index) => index),
  });
  if (expectedCount === 0 || producedCount === 0) return unpaired();

  const choose = (
    score: number,
    seq: readonly number[],
    best: { score: number; seq: readonly number[] },
  ): { score: number; seq: readonly number[] } => {
    if (score > best.score) return { score, seq };
    if (score < best.score) return best;
    for (let i = 0; i < seq.length; i++) {
      if (seq[i] !== best.seq[i]) return seq[i]! < best.seq[i]! ? { score, seq } : best;
    }
    return best;
  };

  if (producedCount <= EXACT_ALIGNMENT_MAX_PRODUCED) {
    // Exact: over the expected rows in order, pair or skip each, with the
    // used produced rows in a bitmask. Ties prefer pairing earlier expected
    // rows to earlier produced rows (the sentinel sorts last).
    const sentinel = producedCount;
    const memo = new Map<number, { score: number; seq: readonly number[] }>();
    const best = (index: number, used: number): { score: number; seq: readonly number[] } => {
      if (index === expectedCount) return { score: 0, seq: [] };
      const key = index * (1 << producedCount) + used;
      const known = memo.get(key);
      if (known !== undefined) return known;
      const rest = best(index + 1, used);
      let outcome: { score: number; seq: readonly number[] } = {
        score: rest.score,
        seq: [sentinel, ...rest.seq],
      };
      for (let produced = 0; produced < producedCount; produced++) {
        if ((used & (1 << produced)) !== 0) continue;
        const deeper = best(index + 1, used | (1 << produced));
        outcome = choose(deeper.score + agree(index, produced), [produced, ...deeper.seq], outcome);
      }
      memo.set(key, outcome);
      return outcome;
    };
    const seq = best(0, 0).seq;
    const paired = seq.map((produced) => (produced === sentinel ? undefined : produced));
    const used = new Set(paired.filter((produced) => produced !== undefined));
    return {
      pairedByExpected: paired,
      extraProduced: Array.from({ length: producedCount }, (_, index) => index).filter(
        (index) => !used.has(index),
      ),
    };
  }

  // Greedy fallback: the best-agreeing pair first, ties by expected then
  // produced order. Deterministic, and exact for the single-pass shapes a
  // large produced list is realistically made of.
  const pairs: { expected: number; produced: number; score: number }[] = [];
  for (let expected = 0; expected < expectedCount; expected++) {
    for (let produced = 0; produced < producedCount; produced++) {
      pairs.push({ expected, produced, score: agree(expected, produced) });
    }
  }
  pairs.sort(
    (left, right) =>
      right.score - left.score || left.expected - right.expected || left.produced - right.produced,
  );
  const pairedByExpected: (number | undefined)[] = Array.from(
    { length: expectedCount },
    () => undefined,
  );
  const takenProduced = new Set<number>();
  for (const pair of pairs) {
    if (pairedByExpected[pair.expected] !== undefined || takenProduced.has(pair.produced)) continue;
    pairedByExpected[pair.expected] = pair.produced;
    takenProduced.add(pair.produced);
  }
  return {
    pairedByExpected,
    extraProduced: Array.from({ length: producedCount }, (_, index) => index).filter(
      (index) => !takenProduced.has(index),
    ),
  };
}

/**
 * The cell-level verdict a collection leaf's rows aggregate to: correct when
 * every row is correct; otherwise the most severe verdict present, wrong
 * before missed before hallucinated. The totals read the rows, not this
 * summary.
 * @param rows - The leaf's row judgements.
 * @returns The aggregate verdict.
 */
const aggregateVerdict = (rows: readonly EvalRowJudgement[]): EvalVerdict => {
  if (rows.every((row) => row.verdict === "correct" || row.verdict === "answered")) {
    return rows[0]!.verdict;
  }
  if (rows.some((row) => row.verdict === "wrong")) return "wrong";
  if (rows.some((row) => row.verdict === "missed")) return "missed";
  return "hallucinated";
};

/** One case's judging state, threaded through the alignment recursion. */
interface JudgingState {
  readonly expectations: ReadonlyMap<string, ResolvedExpectation>;
  readonly structure: CollectionStructure;
  readonly rows: Map<string, EvalRowJudgement[]>;
  /** The corpus's scoring rules; free-text leaves judge presence, not wording. */
  readonly rules: EvalScoringRules;
  /** The leaf inventory entries, by path — the date fold reads a leaf's format. */
  readonly leavesByPath: ReadonlyMap<string, LeafInventoryEntry>;
}

/** Is this leaf one the manifest declares free text? */
const isFreeTextLeaf = (leafPath: string, rules: EvalScoringRules): boolean =>
  rules.freeText.includes(leafPath);

/** The judging variants of a resolved expectation, by the cell rules they follow. */
type Asserted = Extract<ResolvedExpectation, { status: "asserted" }>;

const isJudgedAsserted = (expectation: ResolvedExpectation | undefined): expectation is Asserted =>
  expectation !== undefined &&
  expectation.status === "asserted" &&
  !(expectation.origin === "explicit" && expectation.reviewClass === "pending");

/**
 * Judge one collection level: align its rows once, take the direct leaves'
 * per-row verdicts, and recurse into the nested collections inside each
 * aligned row.
 * @param arrayPath - The array's dotted path.
 * @param parentPath - The enclosing array's dotted path, or "" at the top level.
 * @param outerOrdinals - The enclosing rows' ordinals, outermost first.
 * @param parentRow - The enclosing row, or the run's root fields.
 * @param expectedAbsent - True when this level sits inside an extra outer
 *   row: there is no expected context, so every produced instance is extra.
 * @param state - The judging state.
 */
const judgeLevel = (
  arrayPath: string,
  parentPath: string,
  outerOrdinals: readonly number[],
  parentRow: unknown,
  expectedAbsent: boolean,
  state: JudgingState,
): void => {
  const { expectations, structure, rows, rules, leavesByPath } = state;
  const instances = instancesAt(
    parentRow,
    parentPath === "" ? arrayPath : relativePath(arrayPath, parentPath),
  );
  const direct = structure.directLeaves.get(arrayPath) ?? [];
  const children = structure.childArrays.get(arrayPath) ?? [];
  const push = (leafPath: string, judgement: EvalRowJudgement): void => {
    rows.set(leafPath, [...(rows.get(leafPath) ?? []), judgement]);
  };

  const expectedOrdinals: readonly number[] = expectedAbsent
    ? []
    : [
        ...new Set(
          (structure.leavesUnder.get(arrayPath) ?? []).flatMap((leafPath) => {
            const expectation = expectations.get(leafPath);
            if (!isJudgedAsserted(expectation)) return [];
            const atOuter = descend(expectation.value, outerOrdinals);
            return atOuter === undefined ? [] : [...mentionedOrdinals(atOuter)];
          }),
        ),
      ].sort((left, right) => left - right);

  const alignment = alignRows(expectedOrdinals.length, instances.length, (expected, produced) => {
    const ordinal = expectedOrdinals[expected]!;
    const instance = instances[produced]!;
    let score = 0;
    for (const leafPath of direct) {
      const expectation = expectations.get(leafPath);
      if (!isJudgedAsserted(expectation)) continue;
      const atOuter = descend(expectation.value, outerOrdinals);
      if (atOuter === undefined) continue;
      const keyed = ordinalKeyed(atOuter);
      if (keyed !== undefined ? keyed[String(ordinal)] === undefined : ordinal !== 0) continue;
      const producedValue = leafValueIn(instance, relativePath(leafPath, arrayPath));
      if (producedValue === undefined) continue;
      // Free text aligns by presence: any value is agreement, wording aside.
      if (isFreeTextLeaf(leafPath, rules)) {
        score += 1;
        continue;
      }
      if (
        producedMatches(
          producedValue,
          expectation,
          outerOrdinals,
          ordinal,
          leavesByPath.get(leafPath),
          rules,
        )
      ) {
        score += 1;
      }
    }
    return score;
  });

  // The expected rows, in ordinal order.
  for (const [expected, ordinal] of expectedOrdinals.entries()) {
    const partner = alignment.pairedByExpected[expected];
    const partnerRow = partner === undefined ? undefined : instances[partner];
    for (const leafPath of direct) {
      const expectation = expectations.get(leafPath);
      if (!isJudgedAsserted(expectation)) continue;
      const atOuter = descend(expectation.value, outerOrdinals);
      if (atOuter === undefined) continue;
      const keyed = ordinalKeyed(atOuter);
      const expectedAtRow = keyed !== undefined ? keyed[String(ordinal)] : atOuter;
      if (keyed !== undefined ? keyed[String(ordinal)] === undefined : ordinal !== 0) continue;
      if (partnerRow === undefined) {
        push(leafPath, { verdict: "missed", expected: toJsonValue(expectedAtRow), got: null });
        continue;
      }
      const producedValue = leafValueIn(partnerRow, relativePath(leafPath, arrayPath));
      if (producedValue === undefined) {
        push(leafPath, { verdict: "missed", expected: toJsonValue(expectedAtRow), got: null });
        continue;
      }
      if (isFreeTextLeaf(leafPath, rules)) {
        push(leafPath, {
          verdict: "answered",
          expected: toJsonValue(expectedAtRow),
          got: producedValue,
        });
        continue;
      }
      push(leafPath, {
        verdict: producedMatches(
          producedValue,
          expectation,
          outerOrdinals,
          ordinal,
          leavesByPath.get(leafPath),
          rules,
        )
          ? "correct"
          : "wrong",
        expected: toJsonValue(expectedAtRow),
        got: producedValue,
      });
    }
    for (const child of children) {
      judgeLevel(child, arrayPath, [...outerOrdinals, ordinal], partnerRow ?? {}, false, state);
    }
  }

  // The extra produced rows: hallucinated for each leaf they fill, and the
  // nested levels inside them have no expected context at all.
  for (const produced of alignment.extraProduced) {
    const instance = instances[produced]!;
    for (const leafPath of direct) {
      const expectation = expectations.get(leafPath);
      if (!isJudgedAsserted(expectation)) continue;
      const producedValue = leafValueIn(instance, relativePath(leafPath, arrayPath));
      if (producedValue !== undefined) {
        push(leafPath, { verdict: "hallucinated", expected: null, got: producedValue });
      }
    }
    for (const child of children) {
      judgeLevel(child, arrayPath, outerOrdinals, instance, true, state);
    }
  }

  // A declared-absent leaf takes one hallucinated row per produced instance
  // that fills it — paired or not, the case said nothing happened there.
  for (const leafPath of direct) {
    const expectation = expectations.get(leafPath);
    if (expectation === undefined || expectation.status !== "declared-absent") continue;
    for (const instance of instances) {
      const producedValue = leafValueIn(instance, relativePath(leafPath, arrayPath));
      if (producedValue !== undefined) {
        push(leafPath, { verdict: "hallucinated", expected: null, got: producedValue });
      }
    }
  }
};

/**
 * Judge every collection leaf of one case, over the one shared alignment per
 * collection.
 * @param params - The run's fields, the collection leaves, the resolved
 * expectations, the schema's collection structure, whether the case failed,
 * and whether the corpus is proposal-bearing.
 * @returns One cell per collection leaf path.
 * @category Eval
 */
export function judgeCollectionLeafCells(params: {
  readonly fields: unknown;
  readonly leaves: readonly LeafInventoryEntry[];
  readonly expectations: ReadonlyMap<string, ResolvedExpectation>;
  readonly structure: CollectionStructure;
  readonly caseFailed: boolean;
  readonly withReview: boolean;
  /** The corpus's scoring rules; defaults when the manifest declares no block. */
  readonly rules?: EvalScoringRules;
}): Readonly<Record<string, EvalCell>> {
  const rules = params.rules ?? { dateOrder: "month-first", freeText: [] };
  const state: JudgingState = {
    expectations: params.expectations,
    structure: params.structure,
    rows: new Map(),
    rules,
    leavesByPath: new Map(params.leaves.map((leaf) => [leaf.path, leaf])),
  };
  for (const arrayPath of params.structure.topLevelArrays) {
    judgeLevel(arrayPath, "", [], params.fields, false, state);
  }

  const cells: Record<string, EvalCell> = {};
  for (const leaf of params.leaves) {
    const expectation = params.expectations.get(leaf.path);
    if (expectation === undefined) continue;
    const produced = readProducedLeaf(params.fields, leaf.path, true);
    const base = {
      expected: expectation.status === "asserted" ? toJsonValue(expectation.value) : null,
      got: produced.values.length === 0 ? null : [...produced.values],
      origin: expectation.origin,
      ...(isFreeTextLeaf(leaf.path, rules) ? { freeText: true as const } : {}),
      ...(expectation.status === "unmentioned" || expectation.sourceSpan === undefined
        ? {}
        : { sourceSpan: expectation.sourceSpan }),
      ...(params.withReview ? reviewMember(reviewOf(expectation)) : {}),
    };
    const rows = state.rows.get(leaf.path) ?? [];
    if (expectation.status === "unmentioned") {
      cells[leaf.path] = { ...base, verdict: "unscorable", reason: "unmentioned" };
      continue;
    }
    if (expectation.origin === "explicit" && expectation.reviewClass === "pending") {
      cells[leaf.path] = { ...base, verdict: "unscorable", reason: "unreviewed-proposal" };
      continue;
    }
    if (expectation.status === "declared-absent") {
      cells[leaf.path] =
        rows.length > 0
          ? { ...base, verdict: "hallucinated", rows }
          : { ...base, verdict: params.caseFailed ? "missed" : "correct" };
      continue;
    }
    if (isFreeTextLeaf(leaf.path, rules)) {
      // Presence-only: the rows already carry answered/missed/hallucinated,
      // so the aggregate just reads them — never a wording judgement.
      cells[leaf.path] =
        rows.length === 0
          ? { ...base, verdict: "missed" }
          : { ...base, verdict: aggregateVerdict(rows), rows };
      continue;
    }
    if (!isComparable(leaf, expectation)) {
      cells[leaf.path] = { ...base, verdict: "unscorable", reason: "incomparable-expectation" };
      continue;
    }
    cells[leaf.path] =
      rows.length === 0
        ? { ...base, verdict: "missed" }
        : { ...base, verdict: aggregateVerdict(rows), rows };
  }
  return cells;
}
