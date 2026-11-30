/**
 * @file The strategy vocabulary is covered end to end: every EvalStrategyId
 * has its own build arm, spend bound, prompt measurement and group-walk
 * decision, and the inspect calls table and human render name it. A future
 * strategy id added to `EVAL_STRATEGY_IDS` fails here until every
 * per-strategy switch and every expectation table names it — an id that fell
 * through to another strategy's arm would silently price and run as that
 * strategy.
 *
 * Unknown ids refuse before any chat: the casts below stand in for an id the
 * type union does not know yet, and every switch throws rather than guessing.
 *
 * Every request is the stub chat's; no model, no network, no credential.
 */
import { readFileSync } from "node:fs";

import {
  MAX_NULLABLE_UNIONS_PER_CALL,
  parseSchemaPlan,
  SCHEMA_PLAN_CONTRACT_VERSION,
  splitExtractionSchema,
} from "@azx/ribo-core";
import type { SchemaPlanPiece } from "@azx/ribo-core";
import { expect, test } from "vitest";

import { loadCorpus } from "../corpus/loader.js";
import type { LoadedCorpus } from "../corpus.js";
import { renderHumanReport } from "../render-human.js";
import { asCapableChat } from "./chat.js";
import { EvalError } from "./error.js";
import { measurePromptChars } from "./prompt-size.js";
import { plannedEvalDryRunTargets } from "./plan.js";
import { buildStrategy } from "./strategy.js";
import { estimateSpend } from "./spend-guard.js";
import { buildEvalTarget } from "./target.js";
import { FIXTURE_PER_ROW_CORPUS } from "./test-support/corpus.js";
import { stubChat } from "./test-support/stub-chat.js";
import { EVAL_STRATEGY_IDS } from "./settings.js";
import type { EvalStrategyId, EvalSettingsInput } from "./types.js";
import type { SchemaPlan } from "@azx/ribo-core";

import { inspectSchema, SchemaInspectReportSchema } from "../index.js";
import { inspectSchemaWithPlan } from "../inspect-schema.js";

const CORPUS: LoadedCorpus = loadCorpus(FIXTURE_PER_ROW_CORPUS);
const SCHEMA_DOCUMENT = JSON.parse(
  readFileSync(new URL("../fixtures/corpus-per-row/schema.json", import.meta.url), "utf8"),
) as unknown;

/** An id the type union does not know yet — the stand-in for a future id. */
const UNKNOWN = "unknown-strategy" as EvalStrategyId;

const faultOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const PLAN_PIECES: readonly SchemaPlanPiece[] = [
  {
    name: "Systems",
    description: "The mechanical systems stay together.",
    key: "systems",
    paths: ["systems.name", "systems.fuel"],
  },
  {
    name: "Materials",
    description: "The priced materials stay together.",
    key: "materials",
    paths: ["materials.kind", "materials.cost"],
  },
  {
    name: "Site",
    description: "The site stays together.",
    key: "site",
    paths: ["site.name"],
  },
];

const makePlan = (): SchemaPlan =>
  parseSchemaPlan(
    {
      version: SCHEMA_PLAN_CONTRACT_VERSION,
      schemaFingerprint: "a".repeat(64),
      fieldPaths: PLAN_PIECES.flatMap((piece) => piece.paths),
      pieces: [...PLAN_PIECES],
      provenance: {
        model: "planning-stub",
        backend: "stub-backend",
        createdAt: "2026-11-13T09:00:00.000Z",
      },
    },
    CORPUS.schema,
  );

/** Each id's group-walk decision — the compile-time-exhaustive pin. */
const NEEDS_GROUPS: Record<EvalStrategyId, boolean> = {
  "single-shot": false,
  "per-group": false,
  "per-row": false,
  "presence-narrowed": true,
  planned: false,
};

/**
 * Each id's inspect calls-table field. `undefined` means the strategy's
 * inspect coverage lives elsewhere (the planned block), and a future id must
 * decide where its own count lives — the table refuses to compile without an
 * entry either way.
 */
const INSPECT_FIELD: Record<
  EvalStrategyId,
  "singleShot" | "perGroup" | "perRow" | "presenceNarrowedAtMost" | undefined
> = {
  "single-shot": "singleShot",
  "per-group": "perGroup",
  "per-row": "perRow",
  "presence-narrowed": "presenceNarrowedAtMost",
  planned: undefined,
};

test("every strategy id builds its own rung, walks groups only when it must, prices, measures, inspects and renders", async () => {
  const scripted = stubChat();
  const chat = asCapableChat(scripted);
  const plan = makePlan();

  for (const id of EVAL_STRATEGY_IDS) {
    // Build: the id's own arm constructs without dialling, planned with the
    // plan it requires.
    const { target } = buildEvalTarget(
      CORPUS.schema,
      CORPUS.manifest.prompt,
      CORPUS.manifest.name,
      {},
      [id],
    );
    const extractor = buildStrategy(id, {
      target,
      groups: [],
      chat,
      model: "ribo-test",
      settings: { strategies: [id], model: "ribo-test" },
      ...(id === "planned" ? { plan } : {}),
    });
    expect(typeof extractor.extract).toBe("function");

    // Group walk: decided per id, never inherited.
    expect(NEEDS_GROUPS[id], `group walk for ${id}`).toBeDefined();
    if (!NEEDS_GROUPS[id]) {
      const { groups } = buildEvalTarget(
        CORPUS.schema,
        CORPUS.manifest.prompt,
        CORPUS.manifest.name,
        {},
        [id],
      );
      expect(groups, `no walk for ${id}`).toEqual([]);
    }

    // Spend: the rung's bound is stated, never another strategy's.
    const estimate = estimateSpend({
      corpus: CORPUS,
      arms: [{ strategies: [id], model: "ribo-test" }],
      backend: "openai-compatible",
      model: "ribo-test",
      ...(id === "planned" ? { plan } : {}),
    });
    const rung = estimate.arms[0]?.rungs[0];
    expect(rung?.strategy, `spend for ${id}`).toBe(id);
    expect(rung?.calls, `spend bound for ${id}`).toBeGreaterThan(0);

    // Prompt: the measurement is the id's own, and positive.
    const plannedTargets =
      id === "planned"
        ? plannedEvalDryRunTargets({
            target,
            plan,
            settings: { strategies: [id], model: "ribo-test" },
          })
        : undefined;
    expect(
      measurePromptChars(
        {
          target,
          groups: [],
          transcript: "x".repeat(100),
          ...(plannedTargets === undefined ? {} : { plannedTargets }),
        },
        [id],
      ),
      `prompt measurement for ${id}`,
    ).toBeGreaterThan(0);

    // Inspect: the id's own count field is present in the calls table.
    const report = inspectSchema(SCHEMA_DOCUMENT);
    const field = INSPECT_FIELD[id];
    if (field !== undefined) {
      expect(report.calls?.[field], `inspect field for ${id}`).not.toBeUndefined();
    }

    // Render: the human report names the strategy. The planned strategy's
    // render row exists only on a planned report (its totals line), so an
    // un-planned render is not expected to name it.
    const rendered = renderHumanReport(report);
    if (id !== "planned") {
      expect(rendered, `render for ${id}`).toContain(id);
    }
  }

  // The planned render row: a planned report names the strategy.
  expect(renderHumanReport(await inspectSchemaWithPlan(SCHEMA_DOCUMENT, { plan }))).toContain(
    "planned totals",
  );
  // Construction and measurement dial nothing: the stub saw no request.
  expect(scripted.calls).toHaveLength(0);
});

test("an unknown strategy id refuses before chat in every per-strategy switch", () => {
  const scripted = stubChat();
  const chat = asCapableChat(scripted);
  // The target itself is strategy-neutral — built with no strategies named,
  // so no walk runs and no per-strategy switch is consulted.
  const { target } = buildEvalTarget(
    CORPUS.schema,
    CORPUS.manifest.prompt,
    CORPUS.manifest.name,
    {},
  );

  // Build: refused, naming the id and the known strategies — never run as
  // the planned fall-through.
  let message = "";
  try {
    buildStrategy(UNKNOWN, {
      target,
      groups: [],
      chat,
      model: "ribo-test",
      settings: { strategies: [UNKNOWN], model: "ribo-test" },
    });
  } catch (error) {
    message = faultOf(error);
  }
  expect(message).toContain("unknown-strategy");
  expect(scripted.calls).toHaveLength(0);

  // Group walk: the exhaustive switch throws on an unknown id.
  expect(() =>
    buildEvalTarget(CORPUS.schema, CORPUS.manifest.prompt, CORPUS.manifest.name, {}, [UNKNOWN]),
  ).toThrow();

  // Spend: refused, never priced as another strategy's bound.
  expect(() =>
    estimateSpend({
      corpus: CORPUS,
      arms: [{ strategies: [UNKNOWN], model: "ribo-test" }] as readonly EvalSettingsInput[],
      backend: "openai-compatible",
      model: "ribo-test",
    }),
  ).toThrow(EvalError);

  // Prompt: refused, never measured as another strategy's shape.
  expect(() => measurePromptChars({ target, groups: [], transcript: "x" }, [UNKNOWN])).toThrow(
    EvalError,
  );
});

test("the inspect calls table's per-row count pairs with its reason, and the report self-parses", () => {
  // The count is the scoped-instance split's own piece count plus the one
  // inventory call — read off splitExtractionSchema, never the single-shot
  // selection's pieces.
  const pieces = splitExtractionSchema(CORPUS.schema, {
    maxNullableUnionsPerGroup: MAX_NULLABLE_UNIONS_PER_CALL,
  });
  const report = inspectSchema(SCHEMA_DOCUMENT);
  expect(report.calls?.perRow).not.toBeNull();
  expect(report.calls?.perRow).toBe(1 + pieces.length);
  expect(report.calls?.perRowReason).toBeUndefined();
  expect(SchemaInspectReportSchema.parse(JSON.parse(JSON.stringify(report))).contractVersion).toBe(
    7,
  );
});
