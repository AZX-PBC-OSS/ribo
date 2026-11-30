/**
 * @file How big the prompts a run will send are — measured, not guessed.
 *
 * The spend guard prices a run on what the run will actually send, so the
 * per-call token bound is measured from the messages the strategies really
 * build: core's own `buildMessages` and `buildGroupMessages`, over the run's
 * real target, its real instructions and its real examples, and the longest
 * transcript the corpus holds.
 *
 * The bound is an UPPER bound, and it is built that way on purpose:
 *
 * - the ordinary per-group calls are measured over the WHOLE group, while the
 *   real call is pinned to a projected group or a partitioned piece — a
 *   narrowing, so the whole group is the larger measurement;
 * - planned calls are measured over core's actual projected dry-run targets,
 *   including each target's own semantic instructions and wire schema;
 * - the ordinary group-shaped wire measurement uses the WHOLE extraction
 *   schema, again the larger one;
 * - the transcript is the corpus's longest, while a case carries its own.
 *
 * ONE prompt is not core's to give: the presence phase's two-message shape is
 * built by a module-private builder (`buildPresenceMessages`, in
 * `packages/ribo-core/src/phases/presence-phase.ts`), so it is mirrored here.
 * The mirror is small and fixed, and it is the one place where core's wording
 * and this package's measurement could drift — the call COUNTS, which is where
 * the guard's teeth are, are read from `describeCalls` and cannot drift. If
 * the mirror proves fragile, exporting the builder from core is a separate
 * decision, not this file's. The per-group anchor's calls need no mirror: the
 * inventory prompt is read off the schema inventory's own fields, and the
 * batched fills' prompts off the fill phase's own `plan`, over a synthetic
 * roster sized at the instance cap — the real builders, asked for their work.
 */
import {
  batchedFillPhase,
  buildFillMessages,
  buildGroupMessages,
  buildMessages,
  emptyDraft,
  emptyNotes,
  MAX_NULLABLE_UNIONS_PER_CALL,
  perGroupPlan,
  prepareGroups,
  rosterNoteKey,
  schemaInventory,
  splitExtractionSchema,
  toJsonSchemaForWire,
} from "@azx/ribo-core";
import type {
  AnchoredGroup,
  ChatClient,
  ChatMessage,
  ExtractionGroup,
  ExtractionTarget,
  FieldDescriptionsMode,
  FillScope,
  Group,
  Roster,
  RosterCandidate,
} from "@azx/ribo-core";
import { z } from "zod";

import { EvalError } from "./error.js";
import { EVAL_STRATEGY_IDS } from "./settings.js";
import { PER_GROUP_ANCHOR_INSTANCE_CAP, PER_ROW_INSTANCE_CAP } from "./strategy.js";
import type { EvalSplitCaps, EvalStrategyId } from "./types.js";

/**
 * What the measurement needs: the target the run drives, the groups the
 * presence phase walks, the prompt's own options, and the longest transcript
 * the corpus holds.
 */
export interface PromptSizeInput {
  /** The extraction target every call is built from. */
  readonly target: ExtractionTarget<Record<string, unknown>>;
  /**
   * The walked groups, for the presence-narrowed arm's two call shapes — the
   * walk is skipped for every other strategy, so this is empty when only
   * single-shot, per-group or planned rungs are measured.
   */
  readonly groups: readonly Group[];
  /** Where the field descriptions travel, as the manifest declares. */
  readonly fieldDescriptions?: FieldDescriptionsMode;
  /** The per-group instructions, as core's hook takes them. */
  readonly groupInstructions?: (groupKey: string) => string;
  /** The longest transcript the corpus holds. */
  readonly transcript: string;
  /** Core's actual packed planned targets, when a rung is planned. */
  readonly plannedTargets?: readonly ExtractionTarget<Record<string, unknown>>[];
  /** The run's split caps — the ones the per-group calls pack under. */
  readonly splitCaps?: EvalSplitCaps;
}

/**
 * The presence phase's two messages, mirrored from core's private
 * `buildPresenceMessages` (`packages/ribo-core/src/phases/presence-phase.ts`).
 *
 * The wording is copied verbatim, so the measurement matches the prompt the
 * phase really sends; the file header names the source of truth.
 */
const buildPresenceMessages = (group: Group, transcript: string): ChatMessage[] => {
  // Mirrored from core's `buildPresenceMessages` — the row line included, so
  // the estimate prices the prompt the phase really sends when the schema
  // states a row rule.
  const rowLine =
    group.rowDescription === undefined
      ? ""
      : `\n\nOne row of "${group.key}" is, as the schema states it: ${group.rowDescription}`;
  return [
    {
      role: "system",
      content:
        `For the ${group.key} group, determine which of the following fields are discussed in the auditor's spoken field notes.\n\n` +
        `Return a single JSON object with exactly these keys: ${group.leaves.map((leaf) => leaf.key).join(", ")}. ` +
        `Each value must be a boolean: true if the transcript explicitly discusses the field, ` +
        `false if it is not mentioned, only implied, or unrelated. ` +
        `A field merely implied is false. No extra keys, no commentary, no markdown fences.${rowLine}`,
    },
    { role: "user", content: transcript },
  ];
};

/**
 * The characters a message list carries.
 *
 * Each message's content is counted, plus a small constant per message for
 * the role and the framing the wire adds — a few characters per call, which
 * the token conversion dwarfs anyway.
 */
const charsOf = (messages: readonly ChatMessage[]): number =>
  messages.reduce((total, message) => total + message.content.length + 8, 0);

/**
 * The characters of the wire schema every call carries.
 *
 * The whole extraction schema is measured, while a group-shaped call carries
 * its own group's schema: the whole is the larger measurement, and the guard
 * prices the larger one.
 */
const targetWireChars = (
  target: ExtractionTarget<Record<string, unknown>>,
  fieldDescriptions: FieldDescriptionsMode | undefined,
): number => {
  const rendered = toJsonSchemaForWire(target.extractionSchema, {
    keepDescriptions: fieldDescriptions !== "prompt",
  });
  return JSON.stringify(rendered).length;
};

const wireChars = (input: PromptSizeInput): number =>
  targetWireChars(input.target, input.fieldDescriptions);

/**
 * The characters of the group-shaped calls' messages: the per-group builder,
 * over every group, keeping the largest.
 *
 * The group instructions are core's hook, exactly as the runner passes them,
 * so a group with its own instructions is measured with them.
 */
const groupMessageChars = (input: PromptSizeInput): number => {
  let largest = 0;
  for (const group of input.groups) {
    const messages = buildGroupMessages(
      input.target,
      group.key,
      input.transcript,
      input.groupInstructions,
      undefined,
      undefined,
      input.fieldDescriptions === undefined
        ? undefined
        : { fieldDescriptions: input.fieldDescriptions },
    );
    largest = Math.max(largest, charsOf(messages));
  }
  return largest;
};

/**
 * The split pieces the per-group strategy's own split produces — read off
 * core's `splitExtractionSchema` under the run's caps, never off the presence
 * walk. The two differ wherever a top-level scalar sits beside groups: the
 * split carries it as the unwrapped `""` piece the per-group strategy really
 * sends, while the walk refuses the schema outright.
 *
 * A split that cannot be derived is not measured as failure here — the call
 * bound refuses the run before measurement — so an empty list stands in, and
 * the whole-schema measurement keeps the bound an upper bound.
 */
const perGroupSplitPieces = (input: PromptSizeInput): ReturnType<typeof splitExtractionSchema> => {
  try {
    return splitExtractionSchema(input.target.extractionSchema, {
      maxNullableUnionsPerGroup:
        input.splitCaps?.maxNullableUnionsPerGroup ?? MAX_NULLABLE_UNIONS_PER_CALL,
      ...(input.splitCaps?.maxSerializedCharsPerGroup === undefined
        ? {}
        : { maxSerializedCharsPerGroup: input.splitCaps.maxSerializedCharsPerGroup }),
    });
  } catch {
    return [];
  }
};

const perGroupSplitKeys = (input: PromptSizeInput): readonly string[] => {
  const pieces = perGroupSplitPieces(input);
  if (pieces.length === 0) return [""];
  return [...new Set(pieces.map((piece) => piece.key))];
};

/**
 * The characters of the per-group calls' messages, over the split's own group
 * keys, keeping the largest. The whole-group measurement is the upper bound
 * for any partitioned piece of that group — a piece is a narrowing.
 */
const perGroupMessageChars = (input: PromptSizeInput): number => {
  let largest = 0;
  for (const key of perGroupSplitKeys(input)) {
    const messages = buildGroupMessages(
      input.target,
      key,
      input.transcript,
      input.groupInstructions,
      undefined,
      undefined,
      input.fieldDescriptions === undefined
        ? undefined
        : { fieldDescriptions: input.fieldDescriptions },
    );
    largest = Math.max(largest, charsOf(messages));
  }
  return largest;
};

/**
 * A chat that must never be called: the anchor's own builders read no model.
 */
const neverAnchorChat = (): ChatClient => ({
  complete: () => {
    throw new EvalError(
      "the per-group anchor's prompt measurement made a chat call it must never make",
    );
  },
});

/**
 * One synthetic roster candidate, of the shape the batched fill reads. The
 * verbatim spans are fixed stand-ins: a real span is a transcript substring
 * the transcript length already bounds, and the measurement sizes the ROW
 * LIST — one line per candidate, at the instance cap.
 */
const syntheticCandidate = (groupKey: string, index: number): RosterCandidate => ({
  mentionSpan: `the ${groupKey} row ${index}`,
  discriminator: `${groupKey} row ${index}`,
  distinguishedBy: index === 0 ? null : `the ${groupKey} row ${index} separator`,
  eligibility: "current",
  eligibilitySpan: null,
});

/**
 * The characters of ONE collection group's batched fills: the phase planned
 * over a synthetic roster sized at the given instance cap — the exact
 * messages and wire schemas the run would send, read off the phase rather
 * than a mirror of it. The roster the cap allows is the largest one the calls
 * can carry, so its prompts bound the real ones.
 */
const batchedFillCharsFor = (
  input: PromptSizeInput,
  groupKey: string,
  pieces: readonly ExtractionGroup[],
  instanceCap: number,
): number => {
  const prepared = prepareGroups(input.target, pieces, {
    ...(input.fieldDescriptions === undefined
      ? {}
      : { fieldDescriptions: input.fieldDescriptions }),
  });
  const phase = batchedFillPhase<Record<string, unknown>>({
    target: input.target,
    chat: neverAnchorChat(),
    model: "ribo-eval-prompt-size",
    prepared,
    includeGroup: () => true,
  });
  const roster: Roster = {
    [groupKey]: Array.from({ length: instanceCap }, (_, index) =>
      syntheticCandidate(groupKey, index),
    ),
  };
  const draft = {
    ...emptyDraft<Record<string, unknown>>(),
    notes: emptyNotes().set(rosterNoteKey, roster),
  };
  // THE CAST: the phase's existential `with` hides the item type, so the
  // inferred jobs read as `unknown` — but the plan's items are the fill jobs
  // themselves, whose `messages` and `jsonSchema` are exactly what the run
  // sends. Only those two members are read, and the phase is the one the
  // anchor sub-run runs.
  const jobs = phase.with((def) =>
    def.plan(draft, {
      transcript: { text: input.transcript, annotations: {} },
      target: input.target,
    }),
  ) as readonly { messages: ChatMessage[]; jsonSchema: Record<string, unknown> }[];
  let largest = 0;
  for (const job of jobs) {
    largest = Math.max(largest, charsOf(job.messages) + JSON.stringify(job.jsonSchema).length);
  }
  return largest;
};

/**
 * The characters of ONE anchored group's calls: the inventory prompt (the
 * group-scoped roster schema and instructions) and the batched fills' prompts
 * with a row list sized at the instance cap — the roster the cap allows is
 * the largest one the calls can carry, so its prompts bound the real ones.
 */
const anchoredGroupChars = (input: PromptSizeInput, anchored: AnchoredGroup): number => {
  // The inventory call: the group-scoped schema inventory's own prompt — the
  // messages `extractInventoryCall` builds (system, then transcript) over the
  // roster schema rendered the way it renders it.
  const inv = schemaInventory({
    target: input.target,
    chat: neverAnchorChat(),
    model: "ribo-eval-prompt-size",
    groups: [anchored.key],
  });
  const inventoryChars =
    charsOf([
      { role: "system", content: inv.inventoryInstructions },
      { role: "user", content: input.transcript },
    ]) + JSON.stringify(z.toJSONSchema(inv.rosterSchema, { target: "draft-2020-12" })).length;

  return Math.max(
    inventoryChars,
    batchedFillCharsFor(
      input,
      anchored.key,
      perGroupSplitPieces(input).filter((piece) => piece.key === anchored.key),
      PER_GROUP_ANCHOR_INSTANCE_CAP,
    ),
  );
};

/**
 * The partitioned collection groups the eval arm anchors — read off the real
 * `perGroupPlan` built with the arm's always-on anchor option, so the
 * measurement reads the plan the run builds rather than re-deriving which
 * groups anchor. A plan that cannot be built is not measured here: the call
 * bound refuses the run first. The measurement's own sentinel (a call the
 * builders must never make) is rethrown, never swallowed.
 */
const anchoredGroupsOf = (input: PromptSizeInput): readonly AnchoredGroup[] => {
  try {
    const plan = perGroupPlan({
      target: input.target,
      chat: neverAnchorChat(),
      model: "ribo-eval-prompt-size",
      ...(input.splitCaps?.maxNullableUnionsPerGroup === undefined
        ? {}
        : { maxNullableUnionsPerGroup: input.splitCaps.maxNullableUnionsPerGroup }),
      ...(input.splitCaps?.maxSerializedCharsPerGroup === undefined
        ? {}
        : { maxSerializedCharsPerGroup: input.splitCaps.maxSerializedCharsPerGroup }),
      anchorInventory: {
        inventory: (): never => {
          throw new EvalError(
            "the per-group anchor's prompt measurement made an inventory call it must never make",
          );
        },
      },
    });
    return plan.anchored;
  } catch (error) {
    if (error instanceof EvalError) throw error;
    return [];
  }
};

/**
 * The characters of every anchored group's calls, keeping the largest.
 */
const anchoredChars = (input: PromptSizeInput): number => {
  let largest = 0;
  for (const anchored of anchoredGroupsOf(input)) {
    largest = Math.max(largest, anchoredGroupChars(input, anchored));
  }
  return largest;
};

/**
 * The characters of the per-row arm's calls: the ONE whole-schema inventory
 * prompt, the batched fills' prompts over every collection group's pieces at
 * the per-row instance cap, and the singleton and loose-leaf fills' prompts
 * with a scope block sized at the same cap — the largest roster the cap
 * allows, so the scope block's sibling and excluded lists are at their
 * largest too.
 */
const perRowChars = (input: PromptSizeInput): number => {
  // The inventory call: the whole-schema roster schema and instructions —
  // every collection group's list, in one prompt.
  const inv = schemaInventory({
    target: input.target,
    chat: neverAnchorChat(),
    model: "ribo-eval-prompt-size",
  });
  const inventoryChars =
    charsOf([
      { role: "system", content: inv.inventoryInstructions },
      { role: "user", content: input.transcript },
    ]) + JSON.stringify(z.toJSONSchema(inv.rosterSchema, { target: "draft-2020-12" })).length;

  const pieces = perGroupSplitPieces(input);
  let fillChars = 0;
  for (const key of inv.collectionGroups) {
    fillChars = Math.max(
      fillChars,
      batchedFillCharsFor(
        input,
        key,
        pieces.filter((piece) => piece.key === key),
        PER_ROW_INSTANCE_CAP,
      ),
    );
  }

  // Singletons and loose leaves stay with the per-instance fill phase: its
  // messages, over a scope block whose sibling and excluded lists are sized
  // at the cap — the largest scope the roster can render.
  const prepared = prepareGroups(input.target, pieces, {
    ...(input.fieldDescriptions === undefined
      ? {}
      : { fieldDescriptions: input.fieldDescriptions }),
  });
  for (const piece of prepared) {
    if (piece.isCollection) continue;
    const candidate = syntheticCandidate(piece.key, 0);
    const scope: FillScope = {
      groupKey: piece.key,
      positive: candidate,
      positiveIndex: 0,
      siblings: Array.from({ length: PER_ROW_INSTANCE_CAP - 1 }, (_, index) =>
        syntheticCandidate(piece.key, index + 1),
      ),
      excluded: Array.from({ length: PER_ROW_INSTANCE_CAP - 1 }, (_, index) => ({
        ...syntheticCandidate(piece.key, index + 1),
        eligibility: "not-current",
        eligibilitySpan: `not a ${piece.key || "row"} row ${index + 1}`,
      })),
    };
    const messages = buildFillMessages(
      input.target,
      piece.key,
      0,
      scope,
      input.transcript,
      inv.buildFillInstructions,
      piece.leafKeys,
      piece.schema,
      input.fieldDescriptions === undefined
        ? undefined
        : { fieldDescriptions: input.fieldDescriptions },
    );
    fillChars = Math.max(fillChars, charsOf(messages) + JSON.stringify(piece.jsonSchema).length);
  }
  return Math.max(inventoryChars, fillChars);
};

/**
 * The characters of the presence phase's messages: the mirrored two-message
 * shape, over every group, keeping the largest.
 */
const presenceMessageChars = (input: PromptSizeInput): number => {
  let largest = 0;
  for (const group of input.groups) {
    largest = Math.max(largest, charsOf(buildPresenceMessages(group, input.transcript)));
  }
  return largest;
};

/** The largest actual planned request, with messages and wire schema kept as one target. */
const plannedPromptChars = (input: PromptSizeInput): number => {
  if (input.plannedTargets === undefined) {
    throw new EvalError(
      "the planned strategy has no dry-run targets for prompt measurement " +
        "(fix: supply the reviewed plan used by the run)",
    );
  }
  let largest = 0;
  for (const target of input.plannedTargets) {
    const messages = buildMessages(
      target,
      input.transcript,
      input.fieldDescriptions === undefined
        ? undefined
        : { fieldDescriptions: input.fieldDescriptions },
    );
    largest = Math.max(
      largest,
      charsOf(messages) + targetWireChars(target, input.fieldDescriptions),
    );
  }
  return largest;
};

/**
 * Measure the largest prompt a run over these strategies would send.
 *
 * The measurement is per STRATEGY: a run that never asks a presence question
 * is not charged for one. The result is the largest of the strategies' own
 * measurements — the per-call bound every call of the run is under.
 * @param input - The target, the groups, the prompt options and the transcript.
 * @param strategies - The strategies the run's arms may use.
 * @returns The measured characters, over the prompt and the wire schema.
 */
export function measurePromptChars(
  input: PromptSizeInput,
  strategies: readonly EvalStrategyId[],
): number {
  let largest = 0;
  for (const strategy of strategies) {
    if (strategy === "single-shot") {
      const messages = buildMessages(
        input.target,
        input.transcript,
        input.fieldDescriptions === undefined
          ? undefined
          : { fieldDescriptions: input.fieldDescriptions },
      );
      largest = Math.max(largest, charsOf(messages) + wireChars(input));
      continue;
    }
    if (strategy === "per-group") {
      // The anchored calls are measured, not guessed off the piece prompts:
      // an anchor's inventory and cap-sized batched fills can exceed a
      // piece's own prompt.
      largest = Math.max(
        largest,
        perGroupMessageChars(input) + wireChars(input),
        anchoredChars(input),
      );
      continue;
    }
    if (strategy === "per-row") {
      // The whole-schema inventory and the cap-sized fills are measured off
      // the phases the run really builds — never guessed from piece prompts.
      largest = Math.max(largest, perRowChars(input));
      continue;
    }
    if (strategy === "planned") {
      largest = Math.max(largest, plannedPromptChars(input));
      continue;
    }
    if (strategy === "presence-narrowed") {
      // The presence-narrowed arm makes both kinds of call: the presence
      // phase's own question, and the fill's group-shaped extraction.
      largest = Math.max(
        largest,
        Math.max(presenceMessageChars(input), groupMessageChars(input)) + wireChars(input),
      );
      continue;
    }
    // Unreachable for every EvalStrategyId — the exhaustive coverage test
    // pins each id's own arm above — so an unknown id is refused rather than
    // measured as another strategy.
    throw new EvalError(
      `the "${String(strategy)}" strategy has no prompt measurement — the known strategies ` +
        `are: ${EVAL_STRATEGY_IDS.join(", ")} (fix: name one of those)`,
    );
  }
  return largest;
}
