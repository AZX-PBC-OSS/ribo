/**
 * @file Collection leaves: rows align once per collection, shared by all its
 * leaves, and every leaf is judged per row.
 *
 * The corpus format addresses a collection leaf once, at its element-relative
 * path, and spells a list-valued expectation as an object whose keys are the
 * instance ordinals. The suites here pin the row-aligned rule that follows:
 * the expected rows (the ordinals the collection's leaves mention) and the
 * produced rows (the run's instances) are paired to maximise agreeing leaf
 * values under the bridge, deterministically, ties broken by order — and each
 * leaf then takes one verdict per row: correct, wrong, missed (no partner or
 * no value) or hallucinated (an extra row that fills it).
 */
import { z } from "zod";
import { expect, test } from "vitest";

import { scoreEvalOverSchema } from "./score.js";
import type { ScoreCase } from "./score.js";
import { envelope, extracted } from "./test-support/score.js";
import type { EvalCell } from "./score-types.js";
import type { EvalJsonValue } from "./types.js";

/** The schema under test: one collection group with two leaves. */
const SCHEMA = z.object({
  equipment: z.array(z.object({ type: z.string(), tons: z.number() })),
});

const row = (type: string, tons: number): EvalJsonValue => ({
  type: envelope(type),
  tons: envelope(tons),
});

const both = (rows: readonly EvalJsonValue[]): EvalJsonValue => ({ equipment: [...rows] });

/** The expectation both collection leaves assert, by ordinal. */
const bothExpected = (
  types: readonly string[],
  tons: readonly number[],
): ScoreCase["expected"] => ({
  "equipment.type": {
    status: "asserted",
    value: Object.fromEntries(types.map((value, index) => [String(index), value])),
  },
  "equipment.tons": {
    status: "asserted",
    value: Object.fromEntries(tons.map((value, index) => [String(index), value])),
  },
});

const scoreOf = (expected: ScoreCase["expected"], fields: EvalJsonValue) =>
  scoreEvalOverSchema({
    schema: SCHEMA,
    cases: [{ id: "c", expected, defaults: [] }],
    results: [extracted("c", fields)],
  });

const cellOf = (score: ReturnType<typeof scoreOf>, leaf: string): EvalCell => {
  const cell = score.cases[0]?.cells[leaf];
  if (cell === undefined) throw new Error("no cell");
  return cell;
};

const verdictsOf = (cell: EvalCell): readonly string[] => {
  if (cell.rows === undefined) throw new Error("no rows");
  return cell.rows.map((row) => row.verdict);
};

test("same-length same-order lists score row by row, exactly as the old element-wise rule", () => {
  const score = scoreOf(
    bothExpected(["Furnace", "Boiler"], [2, 3]),
    both([row("Furnace", 2), row("Boiler", 3)]),
  );
  const type = cellOf(score, "equipment.type");
  expect(type.verdict).toBe("correct");
  expect(verdictsOf(type)).toEqual(["correct", "correct"]);

  // The totals count the row verdicts, not the cell: two rows, two leaves.
  expect(score.totals.correct).toBe(4);
  expect(score.totals.judged).toBe(4);
});

test("a leading extra row leaves every expected row correct and one hallucinated row per filled leaf", () => {
  const score = scoreOf(
    bothExpected(["Furnace", "Boiler"], [2, 3]),
    both([row("Whole house", 13), row("Furnace", 2), row("Boiler", 3)]),
  );
  for (const leaf of ["equipment.type", "equipment.tons"]) {
    expect(verdictsOf(cellOf(score, leaf))).toEqual(["correct", "correct", "hallucinated"]);
  }
  expect(score.totals.correct).toBe(4);
  expect(score.totals.hallucinated).toBe(2);
});

test("extra rows interleaved with correct rows score the correct ones correct", () => {
  const score = scoreOf(
    bothExpected(["Furnace", "Boiler"], [2, 3]),
    both([row("Furnace", 2), row("Whole house", 13), row("Boiler", 3)]),
  );
  expect(verdictsOf(cellOf(score, "equipment.type"))).toEqual([
    "correct",
    "correct",
    "hallucinated",
  ]);
  expect(score.totals.correct).toBe(4);
  expect(score.totals.hallucinated).toBe(2);
});

test("a reordered produced list aligns by agreement, not by position", () => {
  const score = scoreOf(
    bothExpected(["Furnace", "Boiler"], [2, 3]),
    both([row("Boiler", 3), row("Furnace", 2)]),
  );
  expect(verdictsOf(cellOf(score, "equipment.type"))).toEqual(["correct", "correct"]);
  expect(score.totals.wrong).toBe(0);
});

test("a sparse expectation compares each mentioned ordinal to its aligned row and judges no other", () => {
  const score = scoreEvalOverSchema({
    schema: SCHEMA,
    cases: [
      {
        id: "c",
        expected: {
          // Ordinals 0 and 2, no 1 — and `tons` mentions only ordinal 0.
          "equipment.type": {
            status: "asserted",
            value: { "0": "Furnace", "2": "Boiler" },
          },
          "equipment.tons": { status: "asserted", value: { "0": 2 } },
        },
        defaults: [],
      },
    ],
    results: [extracted("c", both([row("Furnace", 2), row("Attic", 9), row("Boiler", 3)]))],
  });
  expect(verdictsOf(cellOf(score, "equipment.type"))).toEqual([
    "correct",
    "correct",
    "hallucinated",
  ]);
  // Ordinals 1 and 2 are not judged for `tons` as expected rows — the
  // expectation does not mention them — but the extra row still fills it.
  expect(verdictsOf(cellOf(score, "equipment.tons"))).toEqual(["correct", "hallucinated"]);
  expect(score.totals.correct).toBe(3);
  expect(score.totals.hallucinated).toBe(2);
});

test("an expected row with no partner is missed for each asserted leaf", () => {
  const score = scoreOf(bothExpected(["Furnace", "Boiler"], [2, 3]), both([row("Furnace", 2)]));
  expect(verdictsOf(cellOf(score, "equipment.type"))).toEqual(["correct", "missed"]);
  expect(score.totals.missed).toBe(2);
});

test("the alignment is deterministic: equal scores tie-break by order", () => {
  const score = scoreOf(
    bothExpected(["Furnace"], [2]),
    both([row("Furnace", 2), row("Furnace", 2)]),
  );
  // Both produced rows agree with ordinal 0 equally; the earliest produced
  // row pairs, the other is extra.
  expect(verdictsOf(cellOf(score, "equipment.type"))).toEqual(["correct", "hallucinated"]);
});

test("a nested collection aligns level by level", () => {
  const NESTED = z.object({
    systems: z.array(
      z.object({ name: z.string(), rooms: z.array(z.object({ area: z.number() })) }),
    ),
  });
  const expected = {
    "systems.name": { status: "asserted" as const, value: { "0": "System 1", "1": "System 2" } },
    "systems.rooms.area": {
      status: "asserted" as const,
      value: { "0": { "0": 900, "1": 1200 }, "1": { "0": 1320 } },
    },
  };
  const produced = {
    systems: [
      { name: envelope("System 1"), rooms: [{ area: envelope(900) }, { area: envelope(1200) }] },
      { name: envelope("System 2"), rooms: [{ area: envelope(1320) }] },
    ],
  };
  const score = scoreEvalOverSchema({
    schema: NESTED,
    cases: [{ id: "c", expected, defaults: [] }],
    results: [extracted("c", produced)],
  });
  expect(verdictsOf(cellOf(score, "systems.name"))).toEqual(["correct", "correct"]);
  expect(verdictsOf(cellOf(score, "systems.rooms.area"))).toEqual([
    "correct",
    "correct",
    "correct",
  ]);
  expect(score.totals.correct).toBe(5);

  // A swapped inner list still aligns — at the inner level, per system.
  const swapped = scoreEvalOverSchema({
    schema: NESTED,
    cases: [{ id: "c", expected, defaults: [] }],
    results: [
      extracted("c", {
        systems: [
          {
            name: envelope("System 1"),
            rooms: [{ area: envelope(1200) }, { area: envelope(900) }],
          },
          { name: envelope("System 2"), rooms: [{ area: envelope(1320) }] },
        ],
      }),
    ],
  });
  expect(verdictsOf(cellOf(swapped, "systems.rooms.area"))).toEqual([
    "correct",
    "correct",
    "correct",
  ]);

  // An extra outer row is hallucinated for the leaves it fills, at both levels.
  const extraOuter = scoreEvalOverSchema({
    schema: NESTED,
    cases: [{ id: "c", expected, defaults: [] }],
    results: [
      extracted("c", {
        systems: [
          {
            name: envelope("System 1"),
            rooms: [{ area: envelope(900) }, { area: envelope(1200) }],
          },
          { name: envelope("System 2"), rooms: [{ area: envelope(1320) }] },
          { name: envelope("Whole house"), rooms: [{ area: envelope(1320) }] },
        ],
      }),
    ],
  });
  expect(verdictsOf(cellOf(extraOuter, "systems.name"))).toEqual([
    "correct",
    "correct",
    "hallucinated",
  ]);
  expect(verdictsOf(cellOf(extraOuter, "systems.rooms.area"))).toEqual([
    "correct",
    "correct",
    "correct",
    "hallucinated",
  ]);
});

test("an ordinal a leaf does not mention is judged for no leaf but the ones that mention it", () => {
  const score = scoreOf(
    {
      "equipment.type": {
        status: "asserted",
        value: { "0": "Furnace", "1": "Boiler" },
      },
      // `tons` unmentioned: the leaf is unscorable and takes no rows.
    },
    both([row("Furnace", 2), row("Boiler", 3)]),
  );
  const tons = cellOf(score, "equipment.tons");
  expect(tons.verdict).toBe("unscorable");
  expect(tons.reason).toBe("unmentioned");
  expect(tons.rows).toBeUndefined();
});

test("a declared-absent collection leaf takes one hallucinated row per produced instance", () => {
  const score = scoreOf(
    {
      "equipment.type": { status: "declared-absent" },
      "equipment.tons": { status: "declared-absent" },
    },
    both([row("Furnace", 2), row("Boiler", 3)]),
  );
  const type = cellOf(score, "equipment.type");
  expect(type.verdict).toBe("hallucinated");
  expect(verdictsOf(type)).toEqual(["hallucinated", "hallucinated"]);
  expect(score.totals.hallucinated).toBe(4);
});

test("an expected row whose paired instance abstains on the leaf is missed, not wrong", () => {
  const score = scoreOf(
    bothExpected(["Furnace", "Boiler"], [2, 3]),
    both([
      { type: envelope("Furnace"), tons: { value: null, confidence: 0.9, sourceSpan: "span" } },
      row("Boiler", 3),
    ]),
  );
  expect(verdictsOf(cellOf(score, "equipment.tons"))).toEqual(["missed", "correct"]);
});
