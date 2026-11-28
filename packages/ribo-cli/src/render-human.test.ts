import { expect, test } from "vitest";

import { inspectSchema } from "./index.js";
import { renderHumanReport } from "./render-human.js";

/**
 * @file The human rendering's title line. The renderer pushes an empty spacer
 * after the title, but joins with `""` — the spacer contributes nothing — so
 * the title runs straight into the first labelled line ("schema fingerprint")
 * on one line. The title is a heading: it ends its own line.
 */

test("the title line ends with a line break before the first labelled row", () => {
  const report = inspectSchema({
    type: "object",
    properties: { address: { type: "string", description: "Street address" } },
    required: ["address"],
  });
  const rendered = renderHumanReport(report);

  expect(rendered).toMatch(/^ribo schema inspect — sizing report\n/);
  // The first labelled row starts on its own line, not glued to the title.
  expect(rendered).toContain("\n  schema fingerprint");
});

test("thresholds label rule-based and shared layouts", () => {
  const report = inspectSchema(
    {
      type: "object",
      properties: { address: { type: "string", description: "Street address" } },
      required: ["address"],
    },
    { maxDepth: 50, maxPieceChars: 100_000 },
  );
  const rendered = renderHumanReport(report);

  expect(rendered).toContain("threshold depth (shared)");
  expect(rendered).toContain("threshold pieceChars (rule-based)");
});

test("planned rendering names the exact judged packed call and its semantic layout", () => {
  const base = inspectSchema({
    type: "object",
    properties: { address: { type: "string", description: "Street address" } },
    required: ["address"],
  });
  const rendered = renderHumanReport({
    ...base,
    planFingerprint: "b".repeat(64),
    planned: {
      semanticPieces: [
        {
          name: "Home details",
          key: "home",
          paths: ["home.address"],
          packedCount: 3,
          nullableUnions: 2,
          serializedChars: 500,
          depth: 4,
        },
      ],
      packedCalls: [
        {
          semantic: "Home details",
          key: "home",
          requestName: "ribo-inspect-0-home-1",
          paths: ["home.address"],
          callIndex: 2,
          callCount: 3,
          nullableUnions: 2,
          serializedChars: 180,
          depth: 4,
        },
      ],
      totals: { semanticPieces: 1, packedCalls: 3 },
      notes: [],
    },
    thresholds: [
      {
        measure: "depth",
        layout: "shared",
        limit: 3,
        measured: 4,
        breached: true,
      },
      {
        measure: "pieceChars",
        layout: "planned",
        limit: 100,
        measured: 180,
        breached: true,
        piece: "Home details — call 2 of 3",
      },
    ],
  });

  expect(rendered).toContain("threshold depth (shared)");
  expect(rendered).toContain("threshold pieceChars (planned)");
  expect(rendered).toContain("piece Home details — call 2 of 3");
  expect(rendered).toContain("planned totals");
  expect(rendered).toContain("1 semantic piece(s), 3 packed call(s)");
  expect(rendered).toContain("Home details — call 2 of 3");
  expect(rendered).toContain("ribo-inspect-0-home-1");
});

test("the granularity guidance line points at the shipped doc section that explains it", () => {
  const report = inspectSchema({
    type: "object",
    properties: { address: { type: "string", description: "Street address" } },
    required: ["address"],
  });
  expect(report.granularityViolations).toHaveLength(1);
  const rendered = renderHumanReport(report);

  // The line names the shipped page and its anchor, wherever the reader is.
  expect(rendered).toContain(
    "see node_modules/@azx/ribo-cli/docs/cli/schema.md#granularity-violations",
  );
});

test("All-none document guidance and unchanged empty/leaf, row, and mixed granularity rendering", () => {
  const base = inspectSchema({
    type: "object",
    properties: {
      home: {
        type: "object",
        description: "Home",
        properties: { address: { type: "string", description: "Street address" } },
        required: ["address"],
      },
      notes: { type: "string", description: "Freeform notes" },
    },
    required: ["home", "notes"],
  });
  // Over a document every group reports "none" — the guidance line replaces
  // the count and the per-group list entirely.
  expect(base.granularityViolations.every((v) => v.granularity === "none")).toBe(true);
  const allNone = renderHumanReport(base);
  expect(allNone).toContain(
    "granularity violations  provenance granularity does not apply to a JSON Schema document " +
      '— the document form carries no envelopes, so every group reads as "none" — only the ' +
      "presence-narrowed eval strategy needs leaf granularity — see " +
      "node_modules/@azx/ribo-cli/docs/cli/schema.md#granularity-violations",
  );
  expect(allNone).not.toMatch(/granularity violations\s+\d+/u);
  expect(allNone).not.toContain('derived at "none" provenance granularity');

  // No violations: the count line renders as before.
  const empty = renderHumanReport({ ...base, granularityViolations: [] });
  expect(empty).toMatch(
    /granularity violations\s+0 — see node_modules\/@azx\/ribo-cli\/docs\/cli\/schema\.md#granularity-violations/u,
  );

  // A "row" entry, alone or mixed with "none", is still listed as before.
  const rowOnly = renderHumanReport({
    ...base,
    granularityViolations: [{ group: "home", granularity: "row" }],
  });
  expect(rowOnly).toMatch(
    /granularity violations\s+1 — see node_modules\/@azx\/ribo-cli\/docs\/cli\/schema\.md#granularity-violations/u,
  );
  expect(rowOnly).toContain('    home: derived at "row" provenance granularity');
  const mixed = renderHumanReport({
    ...base,
    granularityViolations: [
      { group: "home", granularity: "row" },
      { group: "notes", granularity: "none" },
    ],
  });
  expect(mixed).toContain('    home: derived at "row" provenance granularity');
  expect(mixed).toContain('    notes: derived at "none" provenance granularity');
});

test("call lines never render a bare unavailable and single-shot says not selected with core's reason", () => {
  // Three shapes, covering every nullable count: an over-union schema
  // (single-shot null), a wire-unsafe group key (per-group and consensus
  // null), and a no-group schema (presence-narrowed null).
  const overUnion = inspectSchema(
    {
      type: "object",
      properties: {
        alpha: {
          type: "object",
          properties: {
            a1: { type: "string", nullable: true },
            a2: { type: "number", nullable: true },
            a3: { type: "boolean", nullable: true },
            a4: { type: "string", nullable: true },
          },
          required: ["a1", "a2", "a3", "a4"],
        },
        beta: {
          type: "object",
          properties: { b1: { type: "string", nullable: true } },
          required: ["b1"],
        },
      },
      required: ["alpha", "beta"],
    },
    { maxNullableUnionsPerGroup: 3 },
  );
  const wireUnsafe = inspectSchema({
    type: "object",
    properties: {
      "hvac: system": {
        type: "object",
        properties: { fuel: { type: "string", nullable: true } },
        required: ["fuel"],
      },
    },
    required: ["hvac: system"],
  });
  const noGroups = inspectSchema({
    type: "object",
    properties: { note: { type: "string", nullable: true } },
    required: ["note"],
  });

  for (const report of [overUnion, wireUnsafe, noGroups]) {
    const rendered = renderHumanReport(report);
    for (const lineText of rendered.split("\n")) {
      if (lineText.includes("unavailable")) {
        // The bare word explains nothing; every unavailable line carries its
        // reason after the em dash.
        expect(lineText).toContain("unavailable — ");
      }
    }
  }

  const rendered = renderHumanReport(overUnion);
  expect(rendered).toMatch(/single-shot\s+not selected — /u);
  expect(rendered).toContain("nullable unions");
  expect(rendered).toContain("--max-nullable-unions-per-group");
  expect(overUnion.calls?.singleShot).toBeNull();
});
