/**
 * @file The date fold and free-text presence scoring: the acceptance matrix
 * for leaves the corpus declares as dates or as free text.
 *
 * The suites drive the internal seam — a schema converted the way the loader
 * converts it (`z.fromJSONSchema`, OpenAPI 3.0), hand-written expectations
 * and hand-written results — so no model, no network and no corpus directory
 * is involved. The date fold is leaf-scoped (only a `format: "date"` string
 * leaf compares as dates) and the manifest's `dateOrder` decides which way a
 * slash numeric date reads; free text is presence only, and its judgements
 * sit in their own total, never in accuracy.
 */
import { z } from "zod";
import { afterEach, describe, expect, test } from "vitest";

import { loadCorpus } from "../corpus/loader.js";
import type { LoadedCorpus } from "../corpus.js";
import { CorpusError } from "../corpus/error.js";
import { sameCalendarDate } from "./score-dates.js";
import { scoreEvalOverSchema, scoreEvalRun } from "./score.js";
import type { ScoreCase } from "./score.js";
import { pendingConfirmedCases } from "./provisional.js";
import type { EvalCell, EvalScore } from "./score-types.js";
import { envelope, extracted, failed } from "./test-support/score.js";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** A schema as the loader builds one: a date leaf, a plain string, a free-text-shaped leaf. */
const converted = (document: unknown): z.ZodObject =>
  z.fromJSONSchema(document as Parameters<typeof z.fromJSONSchema>[0], {
    defaultTarget: "openapi-3.0",
  }) as z.ZodObject;

const DATE_SCHEMA = converted({
  type: "object",
  properties: {
    when: { type: "string", format: "date", description: "the visit date" },
    note: { type: "string", description: "a plain string" },
    why: { type: "string", description: "who pays, as a sentence" },
  },
  required: ["when", "note", "why"],
});

const caseWith = (id: string, path: string, value: string): ScoreCase => ({
  id,
  expected: { [path]: { status: "asserted", value } },
  defaults: [],
});

const cellOf = (score: EvalScore, caseId: string, path: string): EvalCell => {
  const scored = score.cases.find((entry) => entry.caseId === caseId);
  if (scored === undefined) throw new Error(`no scored case "${caseId}"`);
  const cell = scored.cells[path];
  if (cell === undefined) throw new Error(`no cell for "${path}" in "${caseId}"`);
  return cell;
};

describe("the date fold", () => {
  test("a format date leaf reads two writings of one date as the same answer", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [caseWith("iso", "when", "2026-05-13"), caseWith("slash", "when", "5/13/26")],
      results: [
        extracted("iso", { when: envelope("2026-05-13") }),
        extracted("slash", { when: envelope("5/13/26") }),
      ],
    });
    expect(cellOf(score, "iso", "when").verdict).toBe("correct");
    expect(cellOf(score, "slash", "when").verdict).toBe("correct");
  });

  test("a plain string leaf does not date-fold", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [caseWith("wrote", "note", "2026-05-13")],
      results: [extracted("wrote", { note: envelope("5/13/26") })],
    });
    expect(cellOf(score, "wrote", "note").verdict).toBe("wrong");
  });

  test("month-name forms compare as dates", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [
        caseWith("abbrev", "when", "Jun 12, 2026"),
        caseWith("full", "when", "2026-06-12"),
        caseWith("day-first-name", "when", "2026-06-12"),
      ],
      results: [
        extracted("abbrev", { when: envelope("2026-06-12") }),
        extracted("full", { when: envelope("12 June 2026") }),
        extracted("day-first-name", { when: envelope("Jun 12, 2026") }),
      ],
    });
    expect(cellOf(score, "abbrev", "when").verdict).toBe("correct");
    expect(cellOf(score, "full", "when").verdict).toBe("correct");
    expect(cellOf(score, "day-first-name", "when").verdict).toBe("correct");
  });

  test("a day-first manifest reads a day-first slash date, and refuses nothing", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [caseWith("day-first", "when", "24/04/2026")],
      results: [extracted("day-first", { when: envelope("2026-04-24") })],
      scoring: { dateOrder: "day-first" },
    });
    expect(cellOf(score, "day-first", "when").verdict).toBe("correct");
  });

  test("month-first leaves a day-first reading unparseable, and the string fold answers instead", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [caseWith("crossed", "when", "24/04/2026")],
      results: [extracted("crossed", { when: envelope("2026-04-24") })],
    });
    // Under month-first the expectation names month 24 — no date — so the
    // fold falls back to the string comparison, which is a wrong.
    expect(cellOf(score, "crossed", "when").verdict).toBe("wrong");
  });

  test("an unparseable value falls back to the string fold, never silently equal", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [
        caseWith("verbatim", "when", "someday soon"),
        caseWith("different", "when", "someday soon"),
      ],
      results: [
        extracted("verbatim", { when: envelope("someday soon") }),
        extracted("different", { when: envelope("someday else") }),
      ],
    });
    expect(cellOf(score, "verbatim", "when").verdict).toBe("correct");
    expect(cellOf(score, "different", "when").verdict).toBe("wrong");
  });

  test("an impossible calendar date is not a date, and two of them are not equal", () => {
    // February 30th names no date: the parser refuses it, so the fold's
    // callers fall back rather than comparing calendar-wise.
    expect(sameCalendarDate("2026-02-30", "2026-02-30", "month-first")).toBeUndefined();
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [caseWith("impossible", "when", "2026-02-30")],
      results: [extracted("impossible", { when: envelope("2026-03-02") })],
      scoring: { dateOrder: "day-first" },
    });
    expect(cellOf(score, "impossible", "when").verdict).toBe("wrong");
  });

  test("the date fold works through a corpus's alternatives and a declared absence", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: [
        {
          id: "alternative",
          expected: {
            when: { status: "asserted", value: "2026-05-13", alternatives: ["5/13/26"] },
          },
          defaults: [],
        },
        { id: "absent", expected: { when: { status: "declared-absent" } }, defaults: [] },
      ],
      results: [
        extracted("alternative", { when: envelope("Jun 12, 2026".replace("Jun 12", "May 13")) }),
        extracted("absent", {}),
      ],
    });
    expect(cellOf(score, "alternative", "when").verdict).toBe("correct");
    expect(cellOf(score, "absent", "when").verdict).toBe("correct");
  });
});

describe("free text is presence only", () => {
  const cases = (
    value: string,
    status: "asserted" | "declared-absent" = "asserted",
  ): ScoreCase[] => [
    {
      id: "free",
      expected: { why: status === "asserted" ? { status, value } : { status } },
      defaults: [],
    },
  ];

  test("differently worded sentences are answered, not wrong", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays the utility company."),
      results: [extracted("free", { why: envelope("Utility company, paid by the homeowner.") })],
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(score, "free", "why").verdict).toBe("answered");
    expect(cellOf(score, "free", "why").freeText).toBe(true);
  });

  test("the same wording scores answered too, and a plain leaf stays wrong on wording", () => {
    const worded = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays."),
      results: [extracted("free", { why: envelope("The homeowner pays.") })],
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(worded, "free", "why").verdict).toBe("answered");

    const plain = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays."),
      results: [extracted("free", { why: envelope("The homeowner pays.") })],
    });
    expect(cellOf(plain, "free", "why").verdict).toBe("correct");
  });

  test("asserted with no value is missed; declared-absent keeps its rules", () => {
    const missed = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays."),
      results: [extracted("free", {})],
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(missed, "free", "why").verdict).toBe("missed");

    const hallucinated = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays.", "declared-absent"),
      results: [extracted("free", { why: envelope("The homeowner pays.") })],
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(hallucinated, "free", "why").verdict).toBe("hallucinated");

    const quiet = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays.", "declared-absent"),
      results: [extracted("free", {})],
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(quiet, "free", "why").verdict).toBe("correct");
  });

  test("a failed case's free-text silence is missed, never answered", () => {
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: cases("The homeowner pays."),
      results: [failed("free", "the run died")],
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(score, "free", "why").verdict).toBe("missed");
  });

  test("free text keeps the answer rate company and never moves accuracy", () => {
    const scored = (scoring: { freeText?: readonly string[] } | undefined): EvalScore =>
      scoreEvalOverSchema({
        schema: DATE_SCHEMA,
        cases: [
          caseWith("right", "note", "steel"),
          caseWith("wrong-one", "note", "steel"),
          cases("The homeowner pays.")[0]!,
        ],
        results: [
          extracted("right", { note: envelope("steel") }),
          extracted("wrong-one", { note: envelope("copper") }),
          extracted("free", { why: envelope("Something differently worded.") }),
        ],
        ...(scoring === undefined ? {} : { scoring }),
      });
    const without = scored(undefined);
    const withFree = scored({ freeText: ["why"] });
    // Free text answers, counts its own total, and neither accuracy moves:
    // both accuracies read over the ordinary leaves alone.
    expect(withFree.totals.freeText).toBe(1);
    expect(without.totals).toMatchObject({ correct: 1, wrong: 2, judged: 3, answered: 3 });
    expect(withFree.totals).toMatchObject({
      correct: 1,
      wrong: 1,
      judged: 3,
      answered: 3,
      freeText: 1,
    });
    expect(withFree.totals.accuracyOverAnswered).toBeCloseTo(1 / 2);
    expect(withFree.totals.accuracyOverAll).toBeCloseTo(1 / 2);
    expect(without.totals.accuracyOverAnswered).toBeCloseTo(1 / 3);
    expect(without.totals.accuracyOverAll).toBeCloseTo(1 / 3);
  });

  test("a collection free-text leaf aligns rows by presence, not wording", () => {
    const schema = converted({
      type: "object",
      properties: {
        rooms: {
          type: "array",
          description: "The rooms.",
          items: {
            type: "object",
            description: "One room.",
            properties: {
              finding: { type: "string", description: "what the room needs" },
            },
            required: ["finding"],
          },
        },
      },
      required: ["rooms"],
    });
    const scored = (freeText: boolean): EvalScore =>
      scoreEvalOverSchema({
        schema,
        cases: [
          {
            id: "rows",
            expected: {
              "rooms.finding": { status: "asserted", value: { "0": "The window leaks." } },
            },
            defaults: [],
          },
        ],
        results: [
          extracted("rows", {
            rooms: [{ finding: envelope("Water comes in around the window.") }],
          }),
        ],
        ...(freeText ? { scoring: { freeText: ["rooms.finding"] } } : {}),
      });
    const cell = (freeText: boolean): EvalCell => cellOf(scored(freeText), "rows", "rooms.finding");
    expect(cell(false).verdict).toBe("wrong");
    const presence = cell(true);
    expect(presence.verdict).toBe("answered");
    expect(presence.freeText).toBe(true);
    expect(presence.rows?.map((row) => row.verdict)).toEqual(["answered"]);
  });

  test("a pending free-text proposal stays unscorable, and blanket acceptance answers it", () => {
    const cases: ScoreCase[] = [
      {
        id: "free",
        expected: {
          why: {
            status: "asserted",
            value: "The homeowner pays.",
            review: "pending",
            proposal: {
              status: "asserted",
              value: "The homeowner pays.",
              evidence: { quote: "q", input: "i" },
              backend: "stub",
              model: "m",
              proposedAt: "2026-01-01T00:00:00Z",
            },
          },
        },
        defaults: [],
      },
    ];
    const results = [extracted("free", { why: envelope("Differently worded.") })];
    const score = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases,
      results,
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(score, "free", "why").verdict).toBe("unscorable");
    const confirmed = scoreEvalOverSchema({
      schema: DATE_SCHEMA,
      cases: pendingConfirmedCases(cases),
      results,
      scoring: { freeText: ["why"] },
    });
    expect(cellOf(confirmed, "free", "why").verdict).toBe("answered");
  });
});

describe("the manifest's scoring declarations", () => {
  const base = loadCorpus(new URL("../fixtures/corpus", import.meta.url).pathname);
  const dirs: string[] = [];

  const corpusWith = (
    manifest: Record<string, unknown>,
    schemaDocument: unknown = base.schemaDocument,
    expected: Record<string, unknown> = {},
  ): LoadedCorpus => {
    const dir = path.join(tmpdir(), `ribo-score-formats-${Math.random().toString(36).slice(2)}`);
    dirs.push(dir);
    for (const name of ["spoken-note", ""]) {
      mkdirSync(path.join(dir, name), { recursive: true });
    }
    writeFileSync(path.join(dir, "schema.json"), JSON.stringify(schemaDocument));
    writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({ ...manifestOf(base), ...manifest }),
    );
    writeFileSync(
      path.join(dir, "spoken-note", "case.json"),
      JSON.stringify({
        id: "spoken-note",
        inputs: [{ file: "notes.txt", kind: "transcript" }],
        expected,
      }),
    );
    writeFileSync(path.join(dir, "spoken-note", "notes.txt"), "spoken note");
    return loadCorpus(dir);
  };

  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  test("a day-first manifest loads and refuses nothing", () => {
    const corpus = corpusWith({ scoring: { dateOrder: "day-first" } });
    expect(corpus.manifest.scoring).toEqual({ dateOrder: "day-first" });
  });

  test("a free-text declaration naming an unknown leaf is refused by path", () => {
    expect(() => corpusWith({ scoring: { freeText: ["no.such.leaf"] } })).toThrow(CorpusError);
  });

  test("a free-text declaration naming a non-string leaf is refused by path", () => {
    // A number leaf exists in the written schema but cannot hold free text:
    // the refusal names the path, not the schema.
    expect(() =>
      corpusWith(
        { prompt: { instructions: "" }, scoring: { freeText: ["spoken-note.count"] } },
        {
          type: "object",
          properties: {
            spoken: {
              type: "object",
              properties: {
                note: { type: "string", description: "the note" },
                count: { type: "number", description: "how many" },
              },
              required: ["note", "count"],
            },
          },
          required: ["spoken"],
        },
      ),
    ).toThrow(/spoken-note\.count/u);
  });

  test("a free-text declaration rides through scoring", () => {
    const stringLeaf = base.leafInventory.find((entry) => entry.kind === "string");
    if (stringLeaf === undefined) throw new Error("fixture corpus has no string leaf");
    const corpus = corpusWith(
      { prompt: { instructions: "" }, scoring: { freeText: [stringLeaf.path] } },
      base.schemaDocument,
      { [stringLeaf.path]: { status: "asserted", value: "something" } },
    );
    expect(corpus.manifest.scoring?.freeText).toEqual([stringLeaf.path]);
    const results = corpus.cases.map((entry) => ({
      caseId: entry.id,
      status: "extracted" as const,
      fields: { [stringLeaf.path.split(".")[0]!]: {} },
    }));
    const score = scoreEvalRun(corpus, results);
    // A free-text leaf with no produced value is missed — judged presence,
    // counted in its own total.
    expect(score.totals.freeText).toBe(1);
  });
});

/** The fixture manifest's own identity fields, for rebuilding one in a temp dir. */
const manifestOf = (corpus: LoadedCorpus): Record<string, unknown> => ({
  name: corpus.manifest.name,
  schema: corpus.manifest.schema,
  provenance: corpus.manifest.provenance,
  prompt: corpus.manifest.prompt,
  ...(corpus.manifest.combine === undefined ? {} : { combine: corpus.manifest.combine }),
  ...(corpus.manifest.description === undefined
    ? {}
    : { description: corpus.manifest.description }),
});
