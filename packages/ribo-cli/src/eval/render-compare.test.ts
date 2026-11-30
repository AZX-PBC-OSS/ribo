import { expect, test } from "vitest";

import type { EvalCompareReport } from "./compare-report.js";
import { renderCompareReport } from "./render-compare.js";
import type { EvalRunRecordCell } from "./record-schema.js";

const side = {
  corpus: { name: "c", fingerprint: "a".repeat(64) },
  identity: { backend: "stub", model: "m", fingerprint: "b".repeat(64), settings: {} },
  totals: {
    cases: 1,
    correct: 0,
    wrong: 0,
    missed: 0,
    hallucinated: 0,
    unscorable: 1,
    judged: 0,
    answered: 0,
  },
  excludedLeaves: 0,
  excludedCases: 0,
};

const render = (left: EvalRunRecordCell, right: EvalRunRecordCell): string =>
  renderCompareReport({
    left: side,
    right: side,
    axes: [],
    leafPaths: ["x"],
    differences: [{ leafPath: "x", caseId: "k", left, right }],
  } as unknown as EvalCompareReport);

test("a pending proposal's expected value is never printed as a plain answer", () => {
  const pending: EvalRunRecordCell = {
    verdict: "unscorable",
    expected: "secret-proposed",
    got: "y",
    origin: "explicit",
    reason: "unreviewed-proposal",
  };
  const confirmed: EvalRunRecordCell = {
    verdict: "wrong",
    expected: "x",
    got: "y",
    origin: "explicit",
  };
  const out = render(pending, confirmed);
  expect(out).toContain("expected (proposed, unreviewed)");
  expect(out).toContain("(unreviewed-proposal)");
  expect(out).not.toContain("secret-proposed");
  expect(out).toContain('expected "x"');
});

// --- Collection row counts (the row-aligned scoring series) -------------------------

const rows = (verdicts: readonly string[]): EvalRunRecordCell["rows"] =>
  verdicts.map((verdict) => ({
    verdict: verdict as "correct" | "wrong" | "missed" | "hallucinated",
    expected: verdict === "hallucinated" ? null : "x",
    got: verdict === "missed" ? null : "y",
  }));

test("a collection-cell difference renders matched, extra and missing row counts", () => {
  const left: EvalRunRecordCell = {
    verdict: "correct",
    expected: { "0": "x", "1": "x" },
    got: ["x", "x"],
    origin: "explicit",
    rows: rows(["correct", "correct"]),
  };
  const right: EvalRunRecordCell = {
    verdict: "hallucinated",
    expected: { "0": "x", "1": "x" },
    got: ["x", "x", "y"],
    origin: "explicit",
    rows: rows(["correct", "correct", "hallucinated", "missed"]),
  };
  const out = render(left, right);
  expect(out).toContain("matched 2");
  expect(out).toContain("extra 1");
  expect(out).toContain("missing 1");
});

test("a scalar-cell difference renders no row counts", () => {
  const scalar: EvalRunRecordCell = {
    verdict: "wrong",
    expected: "x",
    got: "y",
    origin: "explicit",
  };
  const out = render(scalar, scalar);
  expect(out).not.toContain("matched");
});

test("an answered free-text row counts as matched, not extra or missing", () => {
  const left: EvalRunRecordCell = {
    verdict: "answered",
    expected: "The homeowner pays.",
    got: ["Differently worded."],
    origin: "explicit",
    freeText: true,
    rows: rows(["answered"]),
  };
  const right: EvalRunRecordCell = {
    verdict: "missed",
    expected: "The homeowner pays.",
    got: null,
    origin: "explicit",
    freeText: true,
    rows: rows(["missed"]),
  };
  const out = render(left, right);
  expect(out).toContain("matched 1");
  expect(out).toContain("wrong 0");
  expect(out).toContain("extra 0");
  expect(out).toContain("missing 1");
  expect(out).toContain("left:  answered");
});
