/**
 * @file Task 10 — scoped per-instance fills and assembly.
 *
 * One house-wide inventory pass decides how many recordable instances exist in each
 * collection group. Then each `current` candidate gets one fill call against the
 * same flat group schema the per-group extractor already uses: the response is a
 * single object, never an array, so segmentation is decided once. The prompt adds a
 * scope block between the rules and the transcript that names the positive record,
 * the negative siblings whose facts belong elsewhere, and any excluded candidates.
 *
 * The assembly is generic: the caller supplies an `inventory` function and a
 * `buildFillInstructions` callback that renders the scope block in the host tool's
 * natural language. For Snugg Pro that callback lives in the adapter's
 * `instructions.ts`.
 *
 * **The preset.** Since Wave 5 this is a {@link phasedExtractor} preset of two
 * phases — the inventory phase (`inventory-phase.ts`) runs the roster pass once
 * and interprets all of it in its merge (stated-empty spans, empty-collection
 * seeding, the instance cap), and the fill phase (`fill-phase.ts`) derives one
 * job per `(group, piece, instance)` from the settled roster, makes each job's
 * one chat call, and recombines the outcomes with `mergeGroupPieces`. The
 * scheduling, retry, sibling abort, deadline, unit stream, usage accumulation and
 * closing trust-boundary parse are the engine's. What stays here is the group
 * preparation, every message and scope builder, and {@link normalize}'s
 * application — which deliberately wraps the engine rather than being handed to
 * it (see the note on `normalize` below).
 */

import { z } from "zod";

import { DEFAULT_BACKOFF_BASE_MS, DEFAULT_BACKOFF_CAP_MS } from "../../storage/backoff.js";
import { PER_CALL_CEILING_MS } from "../../async/retry-budget.js";
import { phasedExtractor } from "../../phases/phased-extractor.js";
import type { AnnotatedTranscript } from "../../capture/annotated-transcript.js";
import type { BackoffOptions } from "../../storage/backoff.js";
import type { ChatClient, ChatMessage } from "../../phases/chat-client.js";
import type { Enveloped, NoProvenance } from "../../provenance/enveloped.js";
import type { ExtractionObserver, PhaseUnit } from "../extraction-observer.js";
import type {
  Extractor,
  ExtractionResult,
  ExtractionTarget,
  ExtractOptions,
} from "../extractor.js";
import type { FillScope, InventoryCall, Roster, RosterCandidate } from "../inventory-types.js";
import type { RetryBudgetObserver } from "../../async/retry-budget.js";

import { assertWireSafeSchemaName, narrowToLeaves } from "../extraction-common.js";
import type { FieldDescriptionsMode, FieldGuidanceOptions } from "../field-guidance.js";
import { fieldDescriptionsMode, withFieldGuidance } from "../field-guidance.js";
import { batchedFillPhase } from "../../phases/batched-fill-phase.js";
import { fillPhase } from "../../phases/fill-phase.js";
import { inventoryPhase } from "../../phases/inventory-phase.js";
import type { Phase } from "../../phases/phase.js";
import { partitionedLeafKeys } from "../strategies/per-group.js";
import {
  MAX_NULLABLE_UNIONS_PER_CALL,
  partitionLabelLine,
  splitExtractionSchema,
} from "../schema/split-schema.js";
import type { ExtractionGroup } from "../schema/split-schema.js";
import type { ShapePartitions } from "../shape/derived-shape.js";
import { toJsonSchemaForWire } from "../schema/wire-schema.js";

// Re-export the generic inventory/fill vocabulary from `inventory-types.ts`,
// where both the adapter and the extractor strategy can reach it without a
// package cycle.
/** @category Extraction */
export type { FillScope, Roster, RosterCandidate } from "../inventory-types.js";

/**
 * Options for {@link scopedInstanceExtractor}.
 *
 * The retry budget is derived per phase boundary inside `extract()` — the
 * engine derives each phase's share from the time remaining when that phase's
 * item count is known. This keeps the zero-budget behaviour a real difference
 * from {@link perGroupExtractor}, which derives at construction and throws
 * there: a zero-derived budget with `requireRetryBudget` throws a
 * `TerminalError` from `extract()`, not at construction — no retry
 * fixes a configuration error, and the queue should reach `dead` rather than
 * burn its attempt budget rediscovering that.
 * @category Extraction
 */
export interface ScopedFillOptions<V extends Record<string, unknown>, P = NoProvenance>
  extends BackoffOptions, ExtractionObserver<PhaseUnit>, RetryBudgetObserver {
  /** The field knowledge: name, extraction schema, instructions, and examples. */
  readonly target: ExtractionTarget<V, P>;
  /** The injected chat transport. A fake in tests; a real client in production. */
  readonly chat: ChatClient;
  /** The model id passed through to the endpoint. */
  readonly model: string;
  /** Cap on generated tokens, passed through to each chat request. */
  readonly maxTokens?: number;
  /**
   * The deterministic, model-free pass run AFTER the second trust-boundary parse.
   * Defaults to identity.
   */
  readonly normalize?: (fields: Enveloped<V, P>) => Enveloped<V, P>;
  /**
   * Max concurrent fill calls. Defaults to 4. The inventory call is always serial
   * before any fill can fan out — the phases run in order.
   */
  readonly concurrency?: number;
  /** Max retries per fill call after a transient failure. Defaults to 2. The
   * inventory phase pins its own zero — the roster pass is one-shot, unless
   * {@link retryInventory} opts it into the same budget. */
  readonly maxRetries?: number;
  /**
   * Retry the inventory attempt on a malformed or transient reply, under the
   * fill calls' retry budget ({@link maxRetries}) — the per-group anchor's
   * rule (ADR 0052): one malformed roster reply must not fail the whole case.
   * Defaults to false — the roster pass is one-shot, as this preset's callers
   * have always had.
   */
  readonly retryInventory?: boolean;
  /** Wall-clock ceiling for the whole extraction. Defaults to 15 minutes. */
  readonly stepTimeoutMs?: number;
  /** Conservative upper bound on one chat call's duration. Defaults to 2 minutes. */
  readonly perCallCeilingMs?: number;
  /** Injectable sleep between retries. Defaults to `setTimeout`. */
  readonly delay?: (ms: number) => Promise<void>;
  /**
   * The house-wide inventory pass. Must return a {@link Roster} — optionally
   * wrapped in an {@link InventoryCall} reporting the call's real token usage
   * (core's `extractInventoryCall` and the schema-driven `schemaInventory` do;
   * a bare Roster reports one call and no tokens, as always).
   */
  readonly inventory: (transcript: string) => Promise<Roster | InventoryCall>;
  /**
   * Build the scoped per-instance fill instructions for a group. The adapter owns
   * the natural-language rendering; the extractor owns the calling pattern.
   */
  readonly buildFillInstructions: (groupKey: string, scope: FillScope) => string;
  /**
   * Hard ceiling on `current` instances per group. Exceeding it throws rather than
   * truncating, because a truncated collection silently drops a real system.
   * Defaults to 10.
   */
  readonly instanceCap?: number;
  /**
   * Max nullable unions per fill call before a group is partitioned across
   * multiple calls sharing its key, one per piece per instance
   * ({@link splitExtractionSchema}'s `maxNullableUnionsPerGroup`). Defaults to
   * {@link MAX_NULLABLE_UNIONS_PER_CALL}, the cap measured against Anthropic-family
   * models on the managed route — not an established vendor limit; a caller
   * whose route is bound by a different limit (the pinned OpenAI-compatible
   * route's is a byte cap) supplies its own number. Partitioning multiplies fill
   * calls per instance, never the instance count — the roster and `instanceCap`
   * are unaffected.
   *
   * Counted in unions rather than enveloped leaves, so the number means the same
   * thing whatever provenance granularity a group declared — see
   * {@link PerGroupOptions.maxNullableUnionsPerGroup}.
   */
  readonly maxNullableUnionsPerGroup?: number;
  /**
   * Max serialized JSON Schema characters per piece ({@link splitExtractionSchema}'s
   * `maxSerializedCharsPerGroup`). The library carries no provider's number for it
   * (ADR 0015) — the route's ceiling is the caller's to know. Omitted, no byte-cap
   * packing runs and the union cap is the only partition boundary. Same effect as
   * the per-group preset's option; supplied here so callers routing through the
   * scoped-instance preset don't have to compose `prepareGroups`+`fillPhase` by
   * hand to opt in. Partitioning multiplies fill calls per instance, never the
   * instance count.
   */
  readonly maxSerializedCharsPerGroup?: number;
  /**
   * The derived shape's partitions record (`DerivedExtractionShape.partitions`),
   * forwarded to {@link splitExtractionSchema}: a group with an entry is cut
   * along its parts — one fill call per part per instance, each carrying the
   * part's label line. Absent or empty, every fill is byte-identical to
   * today's.
   */
  readonly partitions?: ShapePartitions;
  /**
   * How each collection group's instances are filled, decided per group at plan
   * time from the roster's current-instance count (design
   * `group-partition-and-batched-fill-design.md` §6):
   *
   * - `"per-instance"` (the default) — one fill call per `(piece, instance)`,
   *   today's behaviour. The batched phase is not added at all, so the phase
   *   list, the unit stream and every request are byte-identical to today's.
   * - `"batched"` — one fill call per `(group, piece)` covering every current
   *   instance in a single response, each element keyed by its roster id.
   * - `{ batchAbove: n }` — batched exactly when the group's current-instance
   *   count exceeds `n`; per-instance otherwise.
   *
   * The mode each collection group with current instances used is recorded on
   * the result's `fillModes` — additive and never persisted.
   */
  readonly fill?: "per-instance" | "batched" | { readonly batchAbove: number };
  /**
   * What happens when one fill call fails, forwarded to both fill phases:
   * `"abort"` (the default) fails the run; `"skip"` abstains the failed piece
   * (per instance for the per-instance fill, on every instance for a batched
   * one) and the run resolves. See `FillPhaseOptions.onItemFailure`.
   */
  readonly onItemFailure?: "abort" | "skip";
  /**
   * Where the schema's field descriptions travel, as in
   * {@link SingleShotOptions.fieldDescriptions}. Applies to the fill calls; the
   * inventory roster's synthetic schema carries no descriptions, so no mode
   * reaches it.
   */
  readonly fieldDescriptions?: FieldGuidanceOptions["fieldDescriptions"];
}

/**
 * Default hard ceiling on current instances per group. The cap exists to fail loudly
 * rather than silently truncate a collection. Exported so the per-group anchor's
 * `PerGroupAnchorInventory.instanceCap` shares the number rather than carrying a
 * second that can drift.
 * @category Extraction
 */
export const DEFAULT_INSTANCE_CAP = 10;

/**
 * The default {@link ScopedFillOptions.delay} — a real `setTimeout` sleep. Tests
 * inject a fake that records the value and resolves immediately.
 */
const defaultDelay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A prepared group, with its per-instance fill schema and error context.
 *
 * @category Extraction
 */
export interface PreparedGroup {
  /** The top-level group key. Empty for the non-grouped fallback. */
  readonly key: string;
  /**
   * Whether the group is a collection of instances. Collection groups are
   * `z.array(ElementSchema)`; singleton groups are a single element schema.
   */
  readonly isCollection: boolean;
  /**
   * The schema the fill response is parsed against — one object with one
   * top-level key. For a partitioned piece this carries only that piece's leaf
   * subset, because `splitExtractionSchema` hands back each piece as its own
   * entry and the array-vs-singleton narrowing is blind to partitioning.
   */
  readonly schema: z.ZodType;
  /** The JSON Schema sent to the model in `responseFormat`. */
  readonly jsonSchema: Record<string, unknown>;
  /**
   * Where this group's field descriptions travel — the mode `prepareGroups`
   * rendered `jsonSchema` in. The fill phase reads it here rather than taking
   * its own option, so the strip and the emission cannot be set apart: a
   * stripped schema whose prompt carries no guidance is the accuracy loss the
   * mode exists to prevent.
   */
  readonly fieldDescriptions: FieldDescriptionsMode;
  /** The base for `responseFormat.json_schema.name`. */
  readonly name: string;
  /** The descriptive prefix for error messages from this group's calls. */
  readonly context: string;
  /**
   * This entry's 0-based position among the pieces sharing `key`, present only
   * when the group's leaves were partitioned across multiple calls. Pieces of
   * one key are filled independently and recombined per instance at assembly —
   * see the fill phase's merge in {@link fillPhase}.
   */
  readonly part?: number;
  /** The total number of pieces sharing `key`, present exactly when `part` is. */
  readonly parts?: number;
  /**
   * The leaf keys THIS piece asks the model for, present only when `part` is
   * defined. Passed to {@link buildFillMessages} so a partitioned piece's
   * few-shot example is narrowed to the same subset its `responseFormat`
   * accepts, rather than showing an assistant turn wider than the call allows.
   */
  readonly leafKeys?: readonly string[];
  /**
   * The partition label this piece was cut along, present only when the group
   * has an entry in the caller's `partitions` — copied from the split's
   * {@link ExtractionGroup.label}. {@link buildFillMessages} renders it as the
   * piece's label line; the merge and the identity are the group's own.
   */
  readonly label?: string;
  /** The group's fields other calls cover — {@link ExtractionGroup.elsewhere}, copied. */
  readonly elsewhere?: readonly string[];
}

/**
 * The options bag {@link buildFillMessages} takes beside its positional inputs.
 *
 * @category Extraction
 */
export interface FillMessageOptions extends FieldGuidanceOptions {
  /**
   * The piece's partition label, when the piece was cut along a part — the
   * label line lands between the base instructions and the field-guidance
   * block.
   */
  readonly label?: string;
  /** The group's fields other calls cover, named in the label line. */
  readonly elsewhere?: readonly string[];
}

/**
 * Project a few-shot example to the single-instance shape a fill call imitates.
 *
 * If the group is a collection, the example's value is an array; the projected
 * assistant turn carries only the element at `instanceIndex`, falling back to the
 * first element if the example has fewer instances. If the example is not an array,
 * the value is used unchanged. Returns `null` when the group key is absent or the
 * array is empty.
 *
 * When `leafKeys` is supplied (a partitioned piece), the projected instance is
 * further narrowed to exactly those leaves — the same narrowing
 * {@link buildGroupMessages} applies for the per-group extractor, so the
 * example's assistant turn never carries fields the piece's `responseFormat`
 * rejects.
 * @category Extraction
 */
export function projectFillExample<F extends Record<string, unknown>>(
  example: { readonly transcript: string; readonly fields: F },
  groupKey: string,
  instanceIndex: number,
  leafKeys?: readonly string[],
): { readonly transcript: string; readonly fields: Record<string, unknown> } | null {
  const fields = example.fields as Record<string, unknown>;
  if (!(groupKey in fields)) return null;
  const groupValue = fields[groupKey];
  const narrow = (element: unknown): unknown =>
    leafKeys ? narrowToLeaves(element, leafKeys) : element;
  if (Array.isArray(groupValue)) {
    const element: unknown = (groupValue[instanceIndex] ?? groupValue[0]) as unknown;
    if (element === undefined) return null;
    return { transcript: example.transcript, fields: { [groupKey]: narrow(element) } };
  }
  return { transcript: example.transcript, fields: { [groupKey]: narrow(groupValue) } };
}

/**
 * Assemble the chat messages for a scoped per-instance fill call.
 *
 * The system message is the scoped per-group instructions from
 * `buildFillInstructions`. Each few-shot example is projected to a single-instance
 * assistant turn so the model does not imitate the array shape of a multi-instance
 * example. The transcript is the final user message — the injection boundary is
 * preserved.
 *
 * `leafKeys` is supplied for a partitioned piece (`ExtractionGroup.part`) so the
 * example's assistant turn is narrowed to the same leaf subset the piece's
 * `responseFormat` accepts — mirroring {@link buildGroupMessages}' `leafKeys`.
 *
 * `pieceSchema` is the zod schema the call is pinned to (the prepared group's
 * own — a collection's single-instance wrapper, a `""` piece's strict object),
 * and `options` the `fieldDescriptions` mode. Under `"prompt"` the system message
 * carries that piece's descriptions as the field-guidance block; the fill phase
 * passes the mode `prepareGroups` recorded on the group, so it always matches
 * the wire schema. Omitted, no block is appended.
 * @category Extraction
 */
export function buildFillMessages<V extends Record<string, unknown>, P = NoProvenance>(
  target: ExtractionTarget<V, P>,
  groupKey: string,
  instanceIndex: number,
  scope: FillScope,
  transcript: string,
  buildFillInstructions: (groupKey: string, scope: FillScope) => string,
  leafKeys?: readonly string[],
  pieceSchema?: z.ZodType,
  options?: FillMessageOptions,
): ChatMessage[] {
  const baseInstructions = buildFillInstructions(groupKey, scope);
  // The label line sits between the adapter's instructions and the guidance
  // block — the partition's scope is core's text, so it lands after the
  // adapter's and before the schema-derived block.
  const label = options?.label;
  const withLabel =
    label === undefined
      ? baseInstructions
      : `${baseInstructions}\n\n${partitionLabelLine(groupKey, label, options?.elsewhere)}`;
  const withGuidance =
    pieceSchema !== undefined && fieldDescriptionsMode(options) === "prompt"
      ? withFieldGuidance(withLabel, pieceSchema)
      : withLabel;
  const messages: ChatMessage[] = [{ role: "system", content: withGuidance }];
  for (const example of target.examples ?? []) {
    const projected = projectFillExample(example, groupKey, instanceIndex, leafKeys);
    if (projected === null) continue;
    messages.push({ role: "user", content: projected.transcript });
    messages.push({ role: "assistant", content: JSON.stringify(projected.fields) });
  }
  messages.push({ role: "user", content: transcript });
  return messages;
}

/**
 * Build the {@link FillScope} for a collection group's current candidate.
 *
 * @category Extraction
 */
export function buildFillScope(
  groupKey: string,
  rosterGroup: readonly RosterCandidate[],
  candidate: RosterCandidate,
  candidateIndex: number,
): FillScope {
  const current = rosterGroup.filter((c) => c.eligibility === "current");
  return {
    groupKey,
    positive: candidate,
    positiveIndex: candidateIndex,
    siblings: current.filter((_, index) => index !== candidateIndex),
    excluded: rosterGroup.filter((c) => c.eligibility !== "current"),
  };
}

/**
 * A placeholder scope for singleton groups that have no roster candidates.
 *
 * @category Extraction
 */
export function singletonFillScope(groupKey: string): FillScope {
  return {
    groupKey,
    positive: {
      mentionSpan: "",
      discriminator: `the ${groupKey} record`,
      distinguishedBy: null,
      eligibility: "current",
      eligibilitySpan: null,
    },
    positiveIndex: 0,
    siblings: [],
    excluded: [],
  };
}

/**
 * Build the prepared groups the scoped-instance phases consume, from the split's
 * {@link ExtractionGroup} list.
 *
 * This is the ONE construction site for {@link PreparedGroup} — lifted out of
 * `scopedInstanceExtractor` and exported so a host composing its own phase list
 * builds the same groups the preset builds, and the test fixtures build them the
 * same way. The members the split provides (key, schema, part, parts, label)
 * become the full prepared shape here: the collection array unwrap (a collection
 * group's fill schema is ONE instance, never the array — that is what makes "a
 * fill cannot add an instance" true), the `draft-2020-12` rendering, the
 * wire-safe name, the error context, and `leafKeys` for a partitioned piece.
 *
 * **The wire name is the FILL variant** — `${target.name}-${key}-fill${partSuffix}`,
 * not `perGroupPlan`'s `${target.name}-${key}${partSuffix}`. Same charset rule,
 * same part suffix; the `-fill` infix keeps the scoped fill call for a key from
 * carrying the same `responseFormat.json_schema.name` as the per-group call for
 * that key, which is the name a log or a route-side error cites — the two
 * strategies name the same group differently so their calls are distinguishable.
 * The name is guarded here: a colon in the target's name or a schema property's
 * key throws at construction naming the character (see
 * `assertWireSafeSchemaName`).
 *
 * The `fieldDescriptions` mode (default `"schema"`) is decided here and only
 * here: under `"prompt"` the rendered `jsonSchema` is stripped, and the mode is
 * recorded on each group so the fill phase emits the same text into the prompt.
 * @category Extraction
 */
export function prepareGroups<V extends Record<string, unknown>, P = NoProvenance>(
  target: ExtractionTarget<V, P>,
  groups: readonly ExtractionGroup[],
  options?: FieldGuidanceOptions,
): readonly PreparedGroup[] {
  const mode = fieldDescriptionsMode(options);
  const keepDescriptions = mode === "schema";
  return groups.map((group) => {
    let schema: z.ZodType;
    let isCollection = false;

    if (group.key !== "" && group.schema instanceof z.ZodObject) {
      const shape = (group.schema as z.ZodObject<z.ZodRawShape>).shape as Record<string, z.ZodType>;
      const value = shape[group.key];
      if (value instanceof z.ZodArray) {
        isCollection = true;
        schema = z.strictObject({ [group.key]: value.element });
      } else {
        schema = group.schema;
      }
    } else {
      schema = group.schema;
    }

    const jsonSchema = toJsonSchemaForWire(schema, { keepDescriptions });
    // A partitioned piece appends `-<part>` so fill calls sharing a group key
    // still get distinct schema names — the same charset-safe suffixing
    // perGroupPlan uses, and for the same reason. The flat (non-grouped) path
    // appends the same suffix: pieces of a partitioned flat schema share
    // `key === ""`, so dropping the suffix there would name N pieces the same
    // and make a route-side error unrecoverable for want of `part`. No
    // `-${group.key}` infix — flat pieces have no group key to slot in.
    const partSuffix = group.part !== undefined ? `-${group.part}` : "";
    const name = group.key
      ? `${target.name}-${group.key}-fill${partSuffix}`
      : `${target.name}-fill${partSuffix}`;
    assertWireSafeSchemaName(name, "prepareGroups");
    // Error contexts must be distinct for the same reason: a parse failure on
    // piece 2 of a 3-piece flat schema is otherwise indistinguishable from the
    // piece-1 failure that just preceded it, because the message above names
    // the target only.
    const context = group.key
      ? group.part !== undefined
        ? `scopedInstanceExtractor: fill for "${target.name}" group "${group.key}" (part ${group.part + 1}/${group.parts})`
        : `scopedInstanceExtractor: fill for "${target.name}" group "${group.key}"`
      : group.part !== undefined
        ? `scopedInstanceExtractor: fill for "${target.name}" (part ${group.part + 1}/${group.parts})`
        : `scopedInstanceExtractor: fill for "${target.name}"`;
    // Only a partitioned piece needs its few-shot example narrowed — an
    // unpartitioned group's example already carries exactly its leaves.
    const leafKeys = group.part !== undefined ? partitionedLeafKeys(group) : undefined;
    return {
      key: group.key,
      isCollection,
      schema,
      jsonSchema,
      fieldDescriptions: mode,
      name,
      context,
      part: group.part,
      parts: group.parts,
      leafKeys,
      label: group.label,
      elsewhere: group.elsewhere,
    };
  });
}

/**
 * The schema the field-guidance walk sees for a prepared group. A collection's
 * fill schema is one unwrapped element (`{ [key]: element }`), which hides the
 * collection from the row-guidance walk — the array is restored here, so a
 * prompt-mode fill carries the row rule the schema states on the items.
 * @category Extraction
 */
export function fillGuidanceSchema(group: PreparedGroup): z.ZodType {
  if (!group.isCollection) return group.schema;
  const shape = (group.schema as z.ZodObject).shape as Record<string, z.ZodType>;
  const element = shape[group.key];
  if (!(element instanceof z.ZodObject)) return group.schema;
  return z.strictObject({ [group.key]: z.array(element) });
}

/**
 * Build a scoped per-instance {@link Extractor} for a target.
 *
 * A {@link phasedExtractor} preset of two phases. On each `extract`:
 *   1. **The inventory phase** runs `inventory(transcript)` — one call,
 *      regardless of how any group's leaves are partitioned — and its merge
 *      interprets the whole roster: a `stated: "none"` entry records its span
 *      in `statedEmptyGroups` and seeds the group `[]`; a group missing from
 *      the roster or carrying no `current` candidates is seeded `[]`; a group
 *      exceeding `instanceCap` throws before any fill call is made — the cap
 *      exists to fail loudly rather than silently truncate a collection, and
 *      partitioning changes leaf count per call, never instance count.
 *   2. **The fill phase** derives one job per `(group, piece, instance)`:
 *      for each top-level group from {@link splitExtractionSchema} — called
 *      with the leaf cap, so a group whose per-instance leaf count exceeds it
 *      arrives as one entry per piece, each carrying only its piece's leaves —
 *      collection groups get one fill call per `current` candidate PER PIECE,
 *      singletons (and the `""` fallback) one call per piece. Each job parses
 *      its response against the single-instance wrapper schema for that group
 *      piece.
 *   3. The fill phase's merge recombines the outcomes: pieces sharing one
 *      `(group, instance)` slot with {@link mergeGroupPieces} — the same
 *      recombination the per-group extractor applies at group level — and
 *      collection arrays indexed by the job's instance index, never by arrival
 *      order. It also writes `raw` — the assembled pre-normalize record.
 *   4. The engine runs the second trust-boundary parse against the full
 *      `extractionSchema`; `normalize` then applies to the parsed fields —
 *      AFTER the parse, exactly as today (see below).
 * @category Extraction
 */
export function scopedInstanceExtractor<V extends Record<string, unknown>, P = NoProvenance>(
  options: ScopedFillOptions<V, P>,
): Extractor<Enveloped<V, P>> {
  const {
    target,
    chat,
    model,
    maxTokens,
    normalize = (fields) => fields,
    concurrency = 4,
    maxRetries = 2,
    retryInventory,
    stepTimeoutMs = 900_000,
    perCallCeilingMs = PER_CALL_CEILING_MS,
    delay = defaultDelay,
    baseMs,
    capMs,
    random,
    inventory,
    buildFillInstructions,
    instanceCap = DEFAULT_INSTANCE_CAP,
    maxNullableUnionsPerGroup,
    maxSerializedCharsPerGroup,
    partitions,
    fill = "per-instance",
    onItemFailure,
    fieldDescriptions,
    onUnit,
    onRetryBudget,
    requireRetryBudget,
  } = options;

  // The union cap defaults to the same ceiling the per-group extractor applies,
  // for the same reason: an over-cap per-instance schema is rejected
  // provider-side, and tier 1 was the one strategy still sending every group
  // whole. The byte cap is a separate opt-in: when the route's structured-
  // output ceiling is character-counted, the union check passes through and
  // the request is rejected at the provider with a 400 indistinguishable from
  // every other schema rejection. PerGroupOptions exposes the same pair for the
  // per-group extractor; this option keeps the two presets symmetric so a
  // caller moving between them doesn't have to learn a second knob shape.
  const splitOptions: {
    maxNullableUnionsPerGroup: number;
    maxSerializedCharsPerGroup?: number;
    partitions?: ShapePartitions;
  } = {
    maxNullableUnionsPerGroup: maxNullableUnionsPerGroup ?? MAX_NULLABLE_UNIONS_PER_CALL,
  };
  if (maxSerializedCharsPerGroup !== undefined) {
    splitOptions.maxSerializedCharsPerGroup = maxSerializedCharsPerGroup;
  }
  if (partitions !== undefined) {
    splitOptions.partitions = partitions;
  }
  const groups = splitExtractionSchema(target.extractionSchema, splitOptions);
  const prepared = prepareGroups(target, groups, { fieldDescriptions });

  // The per-group fill-mode decision (see the `fill` option): the two fill
  // phases' filters are its complement and itself, so a collection is filled
  // by exactly one of them.
  const batchedFor = (key: string, currentInstances: number): boolean => {
    if (fill === "batched") return true;
    if (fill === "per-instance") return false;
    return currentInstances > fill.batchAbove;
  };

  return {
    async extract(
      transcript: AnnotatedTranscript,
      extractOptions?: ExtractOptions,
    ): Promise<ExtractionResult<Enveloped<V, P>>> {
      // The mode decisions are recorded on the result, but the extractor cannot
      // read phase notes after the engine returns — so the includeGroup
      // closures record them as each phase plans, into THIS call's own map.
      // The phases (and engine) are built per call precisely so two overlapping
      // extract() calls never share it — a map held beside the engine would be
      // shared exactly as a module-level one would be.
      const fillModes = new Map<string, "per-instance" | "batched">();
      const includePerInstance = (key: string, count: number): boolean => {
        if (batchedFor(key, count)) return false;
        fillModes.set(key, "per-instance");
        return true;
      };
      const includeBatched = (key: string, count: number): boolean => {
        if (!batchedFor(key, count)) return false;
        fillModes.set(key, "batched");
        return true;
      };

      const phases: Phase<V, P>[] = [
        inventoryPhase<V, P>({
          inventory,
          prepared,
          instanceCap,
          // Opt-in: the default stays one-shot (the option's own doc).
          ...(retryInventory === true ? { maxRetries } : {}),
        }),
        fillPhase<V, P>({
          target,
          chat,
          model,
          maxTokens,
          prepared,
          buildFillInstructions,
          includeGroup: includePerInstance,
          ...(onItemFailure === undefined ? {} : { onItemFailure }),
        }),
        // The batched phase exists only when the host opted into it — with the
        // default "per-instance" the phase list is today's, byte-identically.
        ...(fill === "per-instance"
          ? []
          : [
              batchedFillPhase<V, P>({
                target,
                chat,
                model,
                maxTokens,
                prepared,
                includeGroup: includeBatched,
                ...(onItemFailure === undefined ? {} : { onItemFailure }),
              }),
            ]),
      ];

      const engine = phasedExtractor<V, P>({
        target,
        phases,
        concurrency,
        maxRetries,
        stepTimeoutMs,
        perCallCeilingMs,
        delay,
        // BackoffOptions members pass straight through: the signature is unchanged,
        // so TypeScript would not catch dropping them, and no test supplies them —
        // a silent loss of injectable jitter, which is what makes retry tests
        // deterministic. The defaults match the engine's own.
        baseMs: baseMs ?? DEFAULT_BACKOFF_BASE_MS,
        capMs: capMs ?? DEFAULT_BACKOFF_CAP_MS,
        random,
        requireRetryBudget,
        onRetryBudget,
        onUnit,
      });

      const result = await engine.extract(transcript, extractOptions);
      // `normalize` wraps the engine rather than being handed to it, and both
      // halves of that matter. Today it runs AFTER the closing parse and takes
      // a full `Enveloped<V, P>`; the engine's run-level option runs BEFORE the
      // parse and takes the draft's deep partial. Handing it over would change
      // two things at once: a normalize whose output does not satisfy the
      // schema would newly throw, and the preset would need a cast to bridge
      // the types. Awaiting the engine and applying it to `result.fields`
      // preserves today's order exactly — and needs no cast, because the
      // parsed fields are already `Enveloped<V, P>`.
      return {
        ...result,
        fields: normalize(result.fields),
        fillModes: Object.fromEntries(fillModes),
      };
    },
  };
}
