/**
 * The human rendering of the inspect report (design §1/§8): the same content
 * as the `--json` contract, different dressing — the fingerprint, both
 * versions, the field and group counts, the split caps, the split path, the whole and
 * worst-piece measures, the per-strategy call counts, the guidance coverage,
 * every finding list, any refusal, and the threshold outcomes. Presentation
 * is bin-side — the library owns the computation (the inspect-schema.ts
 * split) — and stays package-internal (Decision D7: the public barrel gains
 * nothing).
 *
 * Colour is the caller's decision (`colorsFor` in colors.ts); without one the
 * rendering is plain, so piped output carries no escape bytes.
 */
import { createColors } from "picocolors";

import type { Colors } from "./colors.js";

import { plannedPackedCallLabel } from "./inspect/threshold-rows.js";
import type {
  FlatReasonReport,
  SchemaInspectReport,
  ThresholdRow,
  WorstPieceReport,
} from "./inspect/report-schema.js";

/** The worst piece's name, in the threshold vocabulary: `${key}` or `${key}-<part>`. */
const pieceLabel = (piece: WorstPieceReport): string =>
  piece.part === undefined ? piece.key : `${piece.key}-${piece.part}`;

const flatReasonText = (reason: FlatReasonReport): string => {
  if (reason.kind === "loose-keys") return `loose top-level keys: ${reason.keys.join(", ")}`;
  return reason.kind === "not-an-object" ? "the document root is not an object" : "no properties";
};

/**
 * An unavailable count is never the bare word: the reason beside it — the
 * v5 contract pairs them — is what tells the operator which knob to turn.
 * The single-shot line reads "not selected" instead: the strategy did not
 * fail, the schema's shape excluded it.
 */
const unavailable = (reason: string | undefined): string =>
  `unavailable — ${reason ?? "no reason was reported"}`;

const callsText = (calls: NonNullable<SchemaInspectReport["calls"]>): [string, string][] => [
  [
    "single-shot",
    calls.singleShot === null
      ? `not selected — ${calls.singleShotReason ?? "no reason was reported"}`
      : `${calls.singleShot} call(s) per attempt`,
  ],
  [
    "per-group",
    calls.perGroup === null
      ? unavailable(calls.perGroupReason)
      : `${calls.perGroup} call(s) per attempt`,
  ],
  [
    "per-row",
    calls.perRow === null ? unavailable(calls.perRowReason) : `${calls.perRow} call(s) per attempt`,
  ],
  [
    "presence-narrowed",
    calls.presenceNarrowedAtMost === null
      ? unavailable(calls.presenceNarrowedReason)
      : `at most ${calls.presenceNarrowedAtMost} call(s) per attempt`,
  ],
  [
    "consensus",
    calls.consensusPerCandidate === null
      ? unavailable(calls.consensusReason)
      : `${calls.consensusPerCandidate} call(s) per candidate`,
  ],
  ["retry budget", `worst case 1 + ${calls.maxRetriesDefault} retries per call`],
];

const thresholdText = (pc: Colors, row: ThresholdRow): string => {
  const measured =
    row.measured === null
      ? "unavailable — a refusal left the measure unmeasured"
      : `${row.measured}`;
  const verdict = row.breached
    ? pc.red(`BREACHED — exceeds the limit ${row.limit}`)
    : `within the limit ${row.limit}`;
  const piece = row.piece === undefined ? "" : `, piece ${row.piece}`;
  return `${measured}${piece} — ${verdict}`;
};

export function renderHumanReport(
  report: SchemaInspectReport,
  pc: Colors = createColors(false),
): string {
  const line = (name: string, value: string): string =>
    `  ${pc.dim(name.padEnd(24, " "))}${value}\n`;
  const out: string[] = [];
  // The title is a heading: it ends its own line (the empty-string spacer
  // below contributes nothing under the "" join).
  out.push(`${pc.bold("ribo schema inspect — sizing report")}\n`);
  out.push("");
  out.push(line("schema fingerprint", report.schemaFingerprint));
  if (report.planFingerprint !== undefined) {
    out.push(line("plan fingerprint", report.planFingerprint));
  }
  out.push(line("cli version", report.cliVersion));
  out.push(line("core version", report.coreVersion));
  out.push(line("fields", `${report.leafCount}`));
  if (report.groupCount !== undefined) {
    out.push(
      line("groups", `${report.groupCount} group key(s), ${report.looseKeyCount} loose key(s)`),
    );
  }
  if (report.path !== undefined) {
    out.push(
      line(
        "split path",
        report.flatReason === undefined
          ? report.path
          : `${report.path} (${flatReasonText(report.flatReason)})`,
      ),
    );
  }
  if (report.callShape !== undefined) out.push(line("call shape", report.callShape));
  if (report.whole !== undefined) {
    out.push(line("whole depth", `${report.whole.depth}`));
    out.push(line("whole serialized chars", `${report.whole.serializedChars}`));
    out.push(line("whole nullable unions", `${report.whole.nullableUnions}`));
  }
  out.push(
    line(
      "worst piece",
      report.worstPiece === null
        ? "none — the split produced no pieces"
        : `${pieceLabel(report.worstPiece)} (${report.worstPiece.serializedChars} serialized chars)`,
    ),
  );
  if (report.pieces !== undefined) {
    out.push(line("pieces", `${report.pieces.length} (one per chat call)`));
  }
  out.push(
    line(
      "split caps",
      report.splitCaps.maxSerializedCharsPerGroup === null
        ? `nullable unions ${report.splitCaps.maxNullableUnionsPerGroup}, byte cap off`
        : `nullable unions ${report.splitCaps.maxNullableUnionsPerGroup}, serialized chars ${report.splitCaps.maxSerializedCharsPerGroup}`,
    ),
  );
  if (report.planned !== undefined) {
    out.push(
      line(
        "planned totals",
        `${report.planned.totals.semanticPieces} semantic piece(s), ` +
          `${report.planned.totals.packedCalls} packed call(s)`,
      ),
    );
    for (const piece of report.planned.semanticPieces) {
      out.push(
        line(
          "planned semantic",
          `${piece.name} (${piece.serializedChars} serialized chars, ` +
            `${piece.packedCount} packed call(s))`,
        ),
      );
    }
    for (const call of report.planned.packedCalls) {
      out.push(
        line(
          "planned packed call",
          `${plannedPackedCallLabel(call)} [${call.requestName}] ` +
            `(${call.serializedChars} serialized chars)`,
        ),
      );
    }
    for (const note of report.planned.notes) out.push(line("planned note", note));
  }
  if (report.calls !== undefined) {
    for (const [name, value] of callsText(report.calls)) out.push(line(name, value));
  }
  // The per-row pointer only earns its line when there are lists to
  // inventory — a schema without collection groups has no rows to keep
  // apart, and the strategy has nothing to do for it.
  if (report.collectionGroups.length > 0) {
    out.push(
      line(
        "per-row strategy",
        `the schema has collection groups (${report.collectionGroups.join(", ")}) — ` +
          `\`ribo eval --strategy per-row\` inventories every list's rows first, then fills each ` +
          `list batched, every element keyed by its row id — see ` +
          `node_modules/@azx/ribo-cli/docs/cli/scoring.md#the-per-row-arm`,
      ),
    );
  }
  const coverage = report.guidanceCoverage;
  const pct = Math.round(coverage.ratio * 100);
  out.push(
    line(
      "guidance coverage",
      `${coverage.described} of ${coverage.total} fields described (${pct}%)`,
    ),
  );
  // Every collection with its row rule — or the missing-description flag, the
  // thing an operator can actually fix in the schema.
  out.push(line("collection row descriptions", `${report.collections.length}`));
  for (const collection of report.collections) {
    out.push(
      collection.rowDescription === null
        ? `    ${collection.path}: no items description — write what one row is, and what is excluded\n`
        : `    ${collection.path}: "${collection.rowDescription}"\n`,
    );
  }

  out.push(line("reformat findings", `${report.reformatFindings.length}`));
  for (const finding of report.reformatFindings) {
    out.push(
      `    ${finding.path}: "${finding.description}" asks for ${finding.directive} reformatting\n`,
    );
  }
  // The pointer names the shipped copy's path inside the installed package —
  // readable where the docs site needs a login. Over a document every group
  // reports "none" (a document cannot carry envelopes), so an all-"none"
  // list is unactionable noise — one guidance line replaces it. Any other
  // granularity ("row") or a mixed list is still named group by group.
  const violations = report.granularityViolations;
  const allNone = violations.length > 0 && violations.every((v) => v.granularity === "none");
  if (allNone) {
    out.push(
      line(
        "granularity violations",
        `provenance granularity does not apply to a JSON Schema document — the document form ` +
          `carries no envelopes, so every group reads as "none" — only the presence-narrowed ` +
          `eval strategy needs leaf granularity — see ` +
          `node_modules/@azx/ribo-cli/docs/cli/schema.md#granularity-violations`,
      ),
    );
  } else {
    out.push(
      line(
        "granularity violations",
        `${violations.length} — see node_modules/@azx/ribo-cli/docs/cli/schema.md#granularity-violations`,
      ),
    );
    for (const violation of violations) {
      out.push(
        `    ${violation.group}: derived at "${violation.granularity}" provenance granularity\n`,
      );
    }
  }
  out.push(line("not visible in the input", `${report.notVisible.length} construct class(es)`));
  for (const construct of report.notVisible) {
    out.push(`    ${construct.construct}: ${construct.detail}\n`);
  }
  if (report.refusal !== undefined) {
    out.push(line(`refusal (${report.refusal.stage})`, report.refusal.message));
  }
  if (report.thresholds !== undefined) {
    for (const row of report.thresholds) {
      out.push(line(`threshold ${row.measure} (${row.layout})`, thresholdText(pc, row)));
    }
  }
  return out.join("");
}
