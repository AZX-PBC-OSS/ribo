/**
 * @file The per-group inventory anchor (ADR 0052): one sub-extractor for a
 * partitioned collection group — one inventory call interpreted for that
 * group, then a batched fill over the group's pieces, every reply element
 * keyed by its roster id.
 *
 * A per-group collection group that partitions across same-key pieces asks
 * each piece's call to decide the row count itself; the pieces' arrays recombine
 * by index (`mergeGroupPieces`), so two pieces that disagree fail the parse —
 * and equal counts in different order would misalign silently. The anchor
 * removes the disagreement: no piece decides the count, the roster does, and
 * `batchedFillPhase` places every element by id. This is ADR 0034's
 * shared-identity rule — partition pieces share the inventory's instance list —
 * applied to the per-group strategy.
 *
 * The sub-run is a `phasedExtractor` over `[inventory, batched-fill]` against a
 * projected one-key target, so its closing trust-boundary parse validates the
 * assembled array alone. Unlike `scopedInstanceExtractor`'s one-shot roster
 * pass, the anchor's inventory attempt is retried under the fill calls' retry
 * budget — one malformed roster reply must not fail the whole case.
 *
 * Two budget facts a caller sizes for:
 *
 *   - **The anchor sub-run counts as ONE entry** in `groupedExtractor`'s
 *     derived budget, but makes one call per piece PLUS the inventory call —
 *     size `perCallCeilingMs` so the budget is honest (the per-group option's
 *     value is forwarded to the sub-run's derivation).
 *   - **The sub-run keeps its own deadline inside the caller's ceiling**: the
 *     engine narrows `min(its stepTimeoutMs, any deadline inherited from the
 *     grouped run's caller)` — it may finish sooner, never later.
 *
 * Unpartitioned collections, singleton groups and the unwrapped remainder are
 * never anchored — `perGroupPlan` only substitutes a partitioned collection
 * group's piece list — so those groups make exactly the calls they made
 * without the option.
 */

import { z } from "zod";

import { phasedExtractor } from "../../phases/phased-extractor.js";
import { batchedFillPhase } from "../../phases/batched-fill-phase.js";
import type { BatchedIdentity } from "../../phases/batched-fill-phase.js";
import { inventoryPhase } from "../../phases/inventory-phase.js";
import type { PhaseUnit } from "../extraction-observer.js";
import type { BackoffOptions } from "../../storage/backoff.js";
import type { ChatClient } from "../../phases/chat-client.js";
import type { Enveloped, NoProvenance } from "../../provenance/enveloped.js";
import type { RetryBudgetObserver } from "../../async/retry-budget.js";
import type {
  ExtractOptions,
  Extractor,
  ExtractionResult,
  ExtractionTarget,
} from "../extractor.js";
import type { InventoryCall, Roster, RosterCandidate } from "../inventory-types.js";
import type { ExtractionGroup } from "../schema/split-schema.js";
import type { FieldGuidanceOptions } from "../field-guidance.js";
import { DEFAULT_INSTANCE_CAP, prepareGroups } from "./instance-fill.js";

/**
 * The inventory provider a per-group anchor sub-run draws on — the T1
 * schema-driven one in production, scoped to the one group the callback names
 * (`schemaInventory({ target, chat, model, groups: [groupKey] }).inventory`),
 * any roster pass with the same shape otherwise. The callback takes the
 * anchored group's key so a whole-schema provider could serve it, but the
 * group-scoped provider is the shape the CLI ships: a whole-schema roster
 * makes every anchored group's call list the rows of every collection in the
 * schema.
 * @category Extraction
 */
export interface PerGroupAnchorInventory {
  /**
   * The roster pass, run once per anchored group with that group's key. May
   * return a bare {@link Roster} (reported as one call, no tokens) or an
   * {@link InventoryCall} carrying the call's real usage. The sub-run
   * interprets only its own group's entry of the roster.
   */
  readonly inventory: (transcript: string, groupKey: string) => Promise<Roster | InventoryCall>;
  /**
   * Hard ceiling on current instances per group. Exceeding it fails the run
   * before any fill call, exactly as `scopedInstanceExtractor`'s cap does.
   * Defaults to that preset's cap.
   */
  readonly instanceCap?: number;
  /**
   * Override for the batched fill instructions, forwarded to
   * `batchedFillPhase`. Omitted, the phase's core default renders the
   * identities in scope, the excluded candidates, and the one
   * element-per-id instruction.
   */
  readonly buildBatchedFillInstructions?: (
    groupKey: string,
    identities: readonly BatchedIdentity[],
    excluded: readonly RosterCandidate[],
  ) => string;
}

/**
 * Options for {@link anchorGroupExtractor}. The timing knobs are the per-group
 * options' own values, forwarded so the sub-run's budget derivation and
 * deadline sit inside the grouped run's ceiling — see the file header.
 * @category Extraction
 */
export interface AnchorGroupOptions<V extends Record<string, unknown>, P = NoProvenance>
  extends BackoffOptions, RetryBudgetObserver {
  /**
   * The sub-run's `PhaseUnit` stream — its OWN vocabulary, not the per-group
   * plan's `GroupUnit` one: a `GroupUnit` observer could not render a phase
   * event, so `perGroupPlan` does not thread its observer here and an anchored
   * entry reports GroupUnit start/done/error as one unit, attempt numbers
   * included. A host composing {@link anchorGroupExtractor} directly supplies
   * this and sees the inventory and batched-fill items live.
   */
  readonly onUnit?: (event: PhaseUnit) => void;
  /** The full extraction target the per-group plan was built from. */
  readonly target: ExtractionTarget<V, P>;
  /** The collection group's key — a top-level array property of the schema. */
  readonly groupKey: string;
  /**
   * The group's partition pieces from `splitExtractionSchema` — every entry
   * carrying `groupKey` (one piece when the group is unpartitioned, though
   * `perGroupPlan` only anchors a partitioned one).
   */
  readonly pieces: readonly ExtractionGroup[];
  /** The inventory provider — see {@link PerGroupAnchorInventory}. */
  readonly anchor: PerGroupAnchorInventory;
  /** The injected chat transport for the fill calls (the inventory provider carries its own). */
  readonly chat: ChatClient;
  /** The model id passed through to each fill request. */
  readonly model: string;
  /** Cap on generated tokens, passed through to each fill request. */
  readonly maxTokens?: number;
  /** Max concurrent items per phase inside the sub-run. Defaults to 4. */
  readonly concurrency?: number;
  /**
   * Max retries per item inside the sub-run — fill calls AND the inventory
   * attempt. Defaults to 2, capped by the derived budget.
   */
  readonly maxRetries?: number;
  /**
   * The sub-run's own wall-clock ceiling, narrowed by any deadline inherited
   * from the grouped run's caller. Defaults to 900_000, matching the
   * per-group option.
   */
  readonly stepTimeoutMs?: number;
  /**
   * Conservative upper bound on ONE item's `run` wall-clock duration, used to
   * derive the sub-run's retry budget. The grouped run's budget treats this
   * whole sub-run as one entry, so size it for the group's pieces' calls plus
   * the inventory call. Defaults to `PER_CALL_CEILING_MS`, matching the
   * per-group option.
   */
  readonly perCallCeilingMs?: number;
  /** Injectable sleep between retry attempts. Defaults to `setTimeout`. */
  readonly delay?: (ms: number) => Promise<void>;
  /** Where the schema's field descriptions travel, as in the per-group option. */
  readonly fieldDescriptions?: FieldGuidanceOptions["fieldDescriptions"];
}

/**
 * Build the anchor sub-extractor for ONE collection group: a phased run of
 * `[inventory, batched-fill]` whose fields are the group's full array, every
 * element keyed by its roster id. See the file header for the shape and the
 * budget facts.
 * @category Extraction
 */
export function anchorGroupExtractor<V extends Record<string, unknown>, P = NoProvenance>({
  target,
  groupKey,
  pieces,
  anchor,
  chat,
  model,
  maxTokens,
  concurrency,
  maxRetries,
  stepTimeoutMs,
  perCallCeilingMs,
  delay,
  fieldDescriptions,
  baseMs,
  capMs,
  random,
  onUnit,
  onRetryBudget,
  requireRetryBudget,
}: AnchorGroupOptions<V, P>): Extractor<Pick<Enveloped<V, P>, typeof groupKey>> {
  // The group's full (unpartitioned) array schema, read off the target's own
  // schema — the pieces each carry a narrowed element, so the closing parse
  // needs the original. THE CAST: a zod object's `.shape` indexes to `any`
  // under zod 4's classic types — the narrowing `split-schema.ts`'s `fieldAt`
  // does once, guarded here by `instanceof`.
  const shape = (target.extractionSchema as unknown as z.ZodObject<z.ZodRawShape>).shape as Record<
    string,
    z.ZodType
  >;
  const arraySchema = shape[groupKey];
  if (!(arraySchema instanceof z.ZodArray)) {
    throw new TypeError(
      `anchorGroupExtractor: group "${groupKey}" of "${target.name}" is not a collection ` +
        `(its schema property is not an array) — only a partitioned collection group is anchored.`,
    );
  }
  // THE CAST: the key's value is the target schema's own enveloped ARRAY (the
  // pieces each narrowed its element), so the one-key strict object IS the
  // enveloped shape of `Pick<V, K>` — the same over-claim every projected
  // piece target makes, validated by the closing parse it feeds.
  const subSchema = z.strictObject({
    [groupKey]: arraySchema,
  }) as unknown as z.ZodType<Enveloped<Record<typeof groupKey, unknown>, P>>;
  const subTarget: ExtractionTarget<Record<typeof groupKey, unknown>, P> = {
    // Distinguishable in a parse error or a route-side log from both the
    // per-group piece calls and the scoped-instance fills.
    name: `${target.name}-${groupKey}-anchor`,
    extractionSchema: subSchema,
    instructions: target.instructions,
  };
  const prepared = prepareGroups(target, pieces, { fieldDescriptions });
  // The inventory attempt is retried under the same budget as the fill calls —
  // `inventoryPhase`'s default is 0 (scoped-instance's one-shot contract,
  // unchanged for its callers); the anchor's whole point is surviving a
  // transient roster miss (ADR 0052).
  const itemRetries = maxRetries ?? 2;

  return {
    extract: (
      transcript,
      extractOptions?: ExtractOptions,
    ): Promise<ExtractionResult<Pick<Enveloped<V, P>, typeof groupKey>>> => {
      const engine = phasedExtractor<Record<typeof groupKey, unknown>, P>({
        target: subTarget,
        phases: [
          inventoryPhase<Record<typeof groupKey, unknown>, P>({
            // The group key rides along: the provider is the group-scoped one
            // in production, and the key is what makes one provider factory
            // serve every anchored group.
            inventory: (transcript) => anchor.inventory(transcript, groupKey),
            prepared,
            instanceCap: anchor.instanceCap ?? DEFAULT_INSTANCE_CAP,
            maxRetries: itemRetries,
          }),
          batchedFillPhase<Record<typeof groupKey, unknown>, P>({
            target: subTarget,
            chat,
            model,
            maxTokens,
            prepared,
            // The sub-run fills exactly this group's pieces — no filter.
            includeGroup: () => true,
            ...(anchor.buildBatchedFillInstructions === undefined
              ? {}
              : { buildBatchedFillInstructions: anchor.buildBatchedFillInstructions }),
          }),
        ],
        concurrency,
        maxRetries,
        stepTimeoutMs,
        perCallCeilingMs,
        delay,
        baseMs,
        capMs,
        random,
        onUnit,
        onRetryBudget,
        requireRetryBudget,
      });
      return engine.extract(transcript, extractOptions) as Promise<
        ExtractionResult<Pick<Enveloped<V, P>, typeof groupKey>>
      >;
    },
  };
}
