/**
 * @file One strategy, one extractor: the executable rungs an arm's ladder is
 * built from.
 *
 * Each executable rung is core's own constructor — `singleShotExtractor`,
 * `perGroupExtractor`, `scopedInstanceExtractor` (the per-row arm),
 * `plannedExtractor`, and the presence-narrowed arm hand-assembled through
 * `phasedExtractor` over `presencePhase` and `presenceFillPhase` — so the
 * settings' retry budget reaches it. Nothing here re-implements a strategy;
 * the runner only wires the options the settings carry, and every id has its
 * own branch: an unknown id is refused, never run as another strategy.
 *
 * The group instructions are core's hook: a function of the group key, not a
 * map. The runner adapts the manifest's map onto it, and a group with no
 * entry falls back to the main instructions — which is also what makes every
 * group-shaped call project its examples to its own group.
 *
 * The per-group arm always anchors a partitioned collection group on the
 * schema-driven inventory (ADR 0053): group-scoped, so each anchored group's
 * inventory call lists only its own rows, with the instance cap below.
 */
import {
  perGroupExtractor,
  phasedExtractor,
  plannedExtractor,
  presenceFillPhase,
  presencePhase,
  schemaInventory,
  scopedInstanceExtractor,
  singleShotExtractor,
} from "@azx/ribo-core";
import type {
  CapableChatClient,
  Enveloped,
  Extractor,
  ExtractionTarget,
  FieldDescriptionsMode,
  Group,
  NoProvenance,
  PerGroupAnchorInventory,
  SchemaInventory,
  SchemaPlan,
} from "@azx/ribo-core";

import { EvalError } from "./error.js";
import { EVAL_STRATEGY_IDS } from "./settings.js";
import type { EvalSettings, EvalStrategyId } from "./types.js";

/**
 * The per-group arm's anchor instance cap (ADR 0053): the hard ceiling on
 * current rows an anchored group's inventory may find before that case is
 * refused. The refusal is core's own, and names the cap and the row count.
 */
export const PER_GROUP_ANCHOR_INSTANCE_CAP = 40;

/**
 * The per-row arm's instance cap: the same hard ceiling, applied to every
 * collection group the whole-schema inventory may find. The refusal is
 * core's own (the inventory phase's), and names the cap and the row count.
 */
export const PER_ROW_INSTANCE_CAP = 40;

/**
 * What one strategy needs to be built: the target, the walked groups, the
 * transport, and the settings' options.
 */
export interface EvalStrategyContext {
  /** The extraction target every strategy runs against. */
  readonly target: ExtractionTarget<Record<string, unknown>>;
  /** The walked groups, for the presence-narrowed arm. */
  readonly groups: readonly Group[];
  /** The capable transport. */
  readonly chat: CapableChatClient;
  /** The model id the calls carry. */
  readonly model: string;
  /** The arm's runner-issued effective settings. */
  readonly settings: EvalSettings;
  /** The parsed semantic plan, supplied separately from JSON settings. */
  readonly plan?: SchemaPlan;
  /** The per-group instructions, as core's hook takes them. */
  readonly groupInstructions?: (groupKey: string) => string;
  /** Where the field descriptions travel, as the manifest declares. */
  readonly fieldDescriptions?: FieldDescriptionsMode;
  /** The injectable sleep between retry attempts. */
  readonly delay?: (ms: number) => Promise<void>;
}

/**
 * The per-group arm's anchor provider (ADR 0053): the schema-driven inventory,
 * built per anchored group over a target narrowed to that one group, so each
 * anchored group's inventory call lists only its own collection's rows. The
 * provider is built lazily — construction (including the dry-run proof that
 * builds the arm against a chat that cannot be called) dials nothing.
 */
const perGroupAnchorInventory = (context: EvalStrategyContext): PerGroupAnchorInventory => {
  const maxTokens = context.settings.responseCap;
  const inventories = new Map<string, SchemaInventory>();
  return {
    instanceCap: PER_GROUP_ANCHOR_INSTANCE_CAP,
    inventory: (transcript, groupKey) => {
      let scoped = inventories.get(groupKey);
      if (scoped === undefined) {
        scoped = schemaInventory({
          target: context.target,
          chat: context.chat,
          model: context.model,
          groups: [groupKey],
          ...(maxTokens === undefined ? {} : { maxTokens }),
        });
        inventories.set(groupKey, scoped);
      }
      return scoped.inventory(transcript);
    },
  };
};

/**
 * Build one rung of the ladder.
 *
 * An absent option is not forwarded: the strategies' own defaults apply, and
 * the runner invents no numbers of its own.
 * @param id - The strategy to build.
 * @param context - The target, the transport and the settings.
 * @returns The strategy's extractor.
 * @category Eval
 */
export function buildStrategy(
  id: EvalStrategyId,
  context: EvalStrategyContext,
): Extractor<Enveloped<Record<string, unknown>, NoProvenance>> {
  const { settings } = context;
  const maxTokens = settings.responseCap === undefined ? {} : { maxTokens: settings.responseCap };
  const guidance =
    context.fieldDescriptions === undefined ? {} : { fieldDescriptions: context.fieldDescriptions };

  if (id === "single-shot") {
    return singleShotExtractor({
      target: context.target,
      chat: context.chat,
      model: context.model,
      ...maxTokens,
      ...guidance,
    });
  }

  if (id === "per-group") {
    return perGroupExtractor({
      target: context.target,
      chat: context.chat,
      model: context.model,
      ...maxTokens,
      ...(settings.maxRetries === undefined ? {} : { maxRetries: settings.maxRetries }),
      ...(context.groupInstructions === undefined
        ? {}
        : { groupInstructions: context.groupInstructions }),
      ...(settings.splitCaps?.maxNullableUnionsPerGroup === undefined
        ? {}
        : { maxNullableUnionsPerGroup: settings.splitCaps.maxNullableUnionsPerGroup }),
      ...(settings.splitCaps?.maxSerializedCharsPerGroup === undefined
        ? {}
        : { maxSerializedCharsPerGroup: settings.splitCaps.maxSerializedCharsPerGroup }),
      anchorInventory: perGroupAnchorInventory(context),
      ...guidance,
      ...(context.delay === undefined ? {} : { delay: context.delay }),
    });
  }

  if (id === "per-row") {
    // One whole-schema inventory pass lists every collection's rows; every
    // collection group fills batched, keyed by row id, so a list's rows
    // never mix (ADR 0054). Singletons and loose leaves stay with the fill
    // phase's own handling of them.
    const inventory = schemaInventory({
      target: context.target,
      chat: context.chat,
      model: context.model,
      ...maxTokens,
    });
    return scopedInstanceExtractor({
      target: context.target,
      chat: context.chat,
      model: context.model,
      ...maxTokens,
      ...(settings.maxRetries === undefined ? {} : { maxRetries: settings.maxRetries }),
      inventory: inventory.inventory,
      buildFillInstructions: inventory.buildFillInstructions,
      instanceCap: PER_ROW_INSTANCE_CAP,
      fill: "batched",
      retryInventory: true,
      ...(settings.splitCaps?.maxNullableUnionsPerGroup === undefined
        ? {}
        : { maxNullableUnionsPerGroup: settings.splitCaps.maxNullableUnionsPerGroup }),
      ...(settings.splitCaps?.maxSerializedCharsPerGroup === undefined
        ? {}
        : { maxSerializedCharsPerGroup: settings.splitCaps.maxSerializedCharsPerGroup }),
      ...guidance,
      ...(context.delay === undefined ? {} : { delay: context.delay }),
    });
  }

  if (id === "presence-narrowed") {
    return phasedExtractor({
      target: context.target,
      phases: [
        presencePhase({ groups: context.groups, chat: context.chat, model: context.model }),
        presenceFillPhase({
          target: context.target,
          groups: context.groups,
          chat: context.chat,
          model: context.model,
          ...maxTokens,
          ...(context.groupInstructions === undefined
            ? {}
            : { groupInstructions: context.groupInstructions }),
          ...(settings.splitCaps?.maxNullableUnionsPerGroup === undefined
            ? {}
            : { maxNullableUnionsPerGroup: settings.splitCaps.maxNullableUnionsPerGroup }),
          ...(settings.splitCaps?.maxSerializedCharsPerGroup === undefined
            ? {}
            : { maxSerializedCharsPerGroup: settings.splitCaps.maxSerializedCharsPerGroup }),
        }),
      ],
      ...(settings.maxRetries === undefined ? {} : { maxRetries: settings.maxRetries }),
      ...(context.delay === undefined ? {} : { delay: context.delay }),
    });
  }

  if (id === "planned") {
    if (context.plan === undefined) {
      throw new EvalError(
        'eval: the "planned" strategy requires a parsed schema plan in the strategy context — ' +
          "the runner supplies it separately from settings (fix: pass the reviewed plan)",
      );
    }
    return plannedExtractor({
      target: context.target,
      plan: context.plan,
      chat: context.chat,
      model: context.model,
      ...maxTokens,
      ...(settings.maxRetries === undefined ? {} : { maxRetries: settings.maxRetries }),
      ...(settings.splitCaps?.maxNullableUnionsPerGroup === undefined
        ? {}
        : { maxNullableUnionsPerGroup: settings.splitCaps.maxNullableUnionsPerGroup }),
      ...(settings.splitCaps?.maxSerializedCharsPerGroup === undefined
        ? {}
        : { maxSerializedCharsPerGroup: settings.splitCaps.maxSerializedCharsPerGroup }),
      ...guidance,
      ...(context.delay === undefined ? {} : { delay: context.delay }),
    });
  }

  // Unreachable for every EvalStrategyId — the exhaustive coverage test pins
  // each id's own arm above — so an id that reaches here runs as no other
  // strategy, and cannot silently price or execute as one.
  throw new EvalError(
    `eval: "${String(id)}" is not a strategy the runner builds — the known strategies are: ` +
      `${EVAL_STRATEGY_IDS.join(", ")} (fix: name one of those)`,
  );
}
