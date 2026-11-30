/**
 * @file Schema-driven inventory and fill instructions — instance-fill without a
 * host adapter.
 *
 * `scopedInstanceExtractor`'s inventory and scope-block rendering were
 * host-supplied: the only implementation lived in the Snugg Pro adapter, so a
 * host with no adapter — the CLI, a consumer trying instance-fill on its own
 * schema — could not run the strategy at all, and the per-group tier it fell
 * back to has no shared row list to keep a partitioned collection's fill calls
 * from deciding the row count themselves (the misalignment `mergeGroupPieces`
 * zipping by index turns into a parse failure).
 *
 * This module is the generic counterpart: given an extraction target, it derives
 * the roster schema (keyed by exactly the target's collection groups), the
 * inventory instructions (from each group's description), and the scoped fill
 * instructions (plain English naming the positive row, its siblings and the
 * excluded rows). Eligibility is the two-word generic vocabulary — `current`
 * (a row this document records in this group) or `not-current` (mentioned but
 * not recorded: an alternative, an option not chosen, an item removed).
 *
 * What this deliberately does not do: it does not touch Snugg Pro's per-vendor
 * eligibility reasons, granularity rules or field names — a host adapter that
 * supplies its own `inventory`/`buildFillInstructions` keeps every behaviour it
 * had. And it does not wire the pieces into an extractor: composition stays the
 * caller's (`scopedInstanceExtractor({ inventory: inv.inventory,
 * buildFillInstructions: inv.buildFillInstructions, … })`).
 */

import { z } from "zod";

import type { ChatClient } from "../../phases/chat-client.js";
import type { NoProvenance } from "../../provenance/enveloped.js";
import { assertWireSafeSchemaName } from "../extraction-common.js";
import type { ExtractionTarget } from "../extractor.js";
import type { FillScope, InventoryCall, Roster } from "../inventory-types.js";
import { extractInventoryCall } from "./inventory.js";

/**
 * Options for {@link schemaInventory}.
 *
 * @category Extraction
 */
export interface SchemaInventoryOptions<V extends Record<string, unknown>, P = NoProvenance> {
  /** The field knowledge: name, extraction schema, instructions, and examples. */
  readonly target: ExtractionTarget<V, P>;
  /** The injected chat transport. A fake in tests; a real client in production. */
  readonly chat: ChatClient;
  /** The model id passed through to the endpoint. */
  readonly model: string;
  /**
   * Cap on generated tokens, passed through to the inventory call's
   * `ChatRequest.maxTokens`. The fill calls stay the extractor's to configure.
   */
  readonly maxTokens?: number;
  /**
   * Each collection group's description, used verbatim in the inventory
   * instructions. Absent for a key, the group property's own zod description
   * (`extractionSchema.shape[key].description`) is used; absent both, the key
   * itself stands in.
   */
  readonly groupDescriptions?: Readonly<Record<string, string>>;
  /**
   * The collection groups the inventory covers — a narrowing for a caller
   * that runs one inventory per group (the per-group anchor, ADR 0052: a
   * whole-schema roster would list every collection's rows in every
   * anchored group's call). Absent, every collection group of the schema is
   * covered — today's behaviour. A key that names no collection group of the
   * schema is a construction-time TypeError. Narrowed to exactly ONE group,
   * the wire name appends that key (`${target.name}-${key}-inventory`), so
   * per-group calls are distinguishable on the wire.
   */
  readonly groups?: readonly string[];
}

/**
 * What {@link schemaInventory} builds: the roster schema, the inventory
 * instructions, the inventory call that returns a {@link Roster} and reports
 * its usage, and the scoped fill instructions. Each member plugs into the
 * corresponding {@link scopedInstanceExtractor} option.
 *
 * @category Extraction
 */
export interface SchemaInventory {
  /**
   * The roster schema the inventory response is parsed against, keyed by
   * exactly the target's collection groups. Per group, an array of candidates
   * or the stated-empty form with its span.
   */
  readonly rosterSchema: z.ZodType<Roster>;
  /** The inventory instructions, derived from each collection group's description. */
  readonly inventoryInstructions: string;
  /** The target's collection-group keys, in schema declaration order. */
  readonly collectionGroups: readonly string[];
  /**
   * Run one house-wide inventory call through `extractInventoryCall` and return
   * the roster wrapped with the call's real token usage, so spend tracking does
   * not undercount. Pass this as the extractor's `inventory` option.
   */
  readonly inventory: (transcript: string) => Promise<InventoryCall>;
  /**
   * The scoped per-instance fill instructions: plain English naming the
   * positive row by its discriminator, the sibling rows whose facts belong on
   * their own records, and the excluded rows to record nowhere. Handles the
   * singleton scope the fill phase renders too. Pass this as the extractor's
   * `buildFillInstructions` option.
   */
  readonly buildFillInstructions: (groupKey: string, scope: FillScope) => string;
}

/**
 * One candidate on the generic roster's wire, split current/not-current so no
 * field is nullable — a nullable renders as a two-level `anyOf` per path, and
 * the roster sits at the structured-output route's depth cap already (ADR 0025,
 * which is also why `distinguishedBy` is a plain string whose absent span is
 * `""`). The two branches parse into the same {@link RosterCandidate} shape.
 */
const rosterCandidateSchema = z.union([
  // A current (recordable) candidate: no exclusion span needed.
  z.strictObject({
    mentionSpan: z.string(),
    discriminator: z.string(),
    distinguishedBy: z.string(),
    eligibility: z.literal("current"),
    eligibilitySpan: z.null(),
  }),
  // A not-current candidate: the span where the transcript un-recorded it is required.
  z.strictObject({
    mentionSpan: z.string(),
    discriminator: z.string(),
    distinguishedBy: z.string(),
    eligibility: z.literal("not-current"),
    eligibilitySpan: z.string().min(1),
  }),
]);

/** One group of candidates, or the stated-empty form with its grounding span. */
const rosterGroupSchema = z.union([
  // No refine on a later candidate's distinguishedBy: the model can miss the
  // separating span, and a refine here turned one malformed field into a
  // failed case — the empty span is tolerated instead (ADR 0052).
  z.array(rosterCandidateSchema),
  z.strictObject({ stated: z.literal("none"), span: z.string().min(1) }),
]);

/**
 * The collection-group keys of an extraction schema: the top-level properties
 * whose value is an array, in declaration order. THE CAST: a zod object's
 * `.shape` indexes to `any` under zod 4's classic types — the same narrowing
 * `split-schema.ts`'s `fieldAt` does once, guarded here by `instanceof`.
 */
function collectionGroupKeys(schema: z.ZodType): readonly string[] {
  if (!(schema instanceof z.ZodObject)) return [];
  const shape = (schema as z.ZodObject<z.ZodRawShape>).shape as Record<string, z.ZodType>;
  return Object.keys(shape).filter((key) => shape[key] instanceof z.ZodArray);
}

/**
 * A group's row rule: the array's ELEMENT description first — the items
 * description is what one row is — falling back to the array's own
 * description, then `""`. Same narrowing as {@link collectionGroupKeys}.
 */
function groupDescription(schema: z.ZodType, key: string): string {
  if (!(schema instanceof z.ZodObject)) return "";
  const shape = (schema as z.ZodObject<z.ZodRawShape>).shape as Record<string, z.ZodType>;
  const value = shape[key];
  if (value === undefined) return "";
  if (value instanceof z.ZodArray) {
    const element = value.element as z.ZodType;
    if (element.description) return element.description;
  }
  return value.description ?? "";
}

/**
 * Build the inventory instructions: what a candidate is, the current/not-current
 * vocabulary, the span discipline, and one line per collection group carrying
 * its description.
 */
function buildInventoryInstructions(
  schema: z.ZodType,
  groups: readonly { key: string; description: string }[],
): string {
  const groupLines = groups.map(
    ({ key, description }) => `- \`${key}\` — ${description || `every recordable \`${key}\` row`}`,
  );
  return [
    "## System",
    "",
    "You are doing an inventory pass over a transcript. For each resource type below, list every",
    "row the document records. Do not fill any fields yet — only decide which rows exist, which",
    "mentions are not rows, and how to tell the rows apart.",
    "",
    "For each candidate emit exactly these fields:",
    "",
    "- `mentionSpan` — the verbatim substring that introduces the row. It must be a",
    "  character-for-character substring of the transcript; if you cannot paste it into",
    "  find-in-page and match it, you do not have grounds for the candidate.",
    "- `discriminator` — a short handle for later passes to refer to the row by. It has no write",
    "  target.",
    '- `distinguishedBy` — `""` for the first candidate in a group; for every later one, the',
    "  verbatim substring that separates it from the earlier ones.",
    '- `eligibility` — `"current"` for a row this document records in the group; `"not-current"`',
    "  for a mention that is not a row: an alternative considered, an option not chosen, an item",
    "  removed.",
    '- `eligibilitySpan` — the verbatim quote grounding a `"not-current"` verdict; `null` for',
    '  `"current"`.',
    "",
    "### The resource types",
    "",
    ...groupLines,
    "",
    "### Absence",
    "",
    'When the document explicitly states a resource type has no rows, emit `{ "stated": "none",',
    '"span": "<verbatim quote>" }` for that group. An empty array means the document never brings',
    "the type up.",
  ].join("\n");
}

/**
 * Render the scoped fill instructions for one instance: the positive row by its
 * discriminator, the sibling rows whose facts belong on their own records, and
 * the excluded rows to record nowhere.
 */
function renderFillInstructions(groupKey: string, scope: FillScope): string {
  const positive = scope.positive;
  const mention = positive.mentionSpan === "" ? "" : ` (introduced by "${positive.mentionSpan}")`;
  const lines = [
    `Fill the fields for ONE ${groupKey} record only: ${positive.discriminator}${mention}.`,
  ];
  if (scope.siblings.length > 0) {
    const names = scope.siblings.map((s) => s.discriminator).join(", ");
    lines.push(
      `Do not report any fact about the other ${groupKey} records — ${names} — their facts belong` +
        " on their own records.",
    );
  }
  if (scope.excluded.length > 0) {
    const names = scope.excluded
      .map((s) => `${s.discriminator} (excluded: "${s.eligibilitySpan ?? ""}")`)
      .join(", ");
    lines.push(
      `${names} ${scope.excluded.length === 1 ? "was" : "were"} mentioned but not recorded as` +
        ` ${groupKey} rows — report nothing for them in any field.`,
    );
  }
  return lines.join("\n");
}

/**
 * Build a schema-driven inventory and fill-instruction set for a target.
 *
 * The roster schema is keyed by exactly the target's collection groups (its
 * top-level array properties); singleton groups get no roster entry, matching
 * the inventory phase's rule that only collection groups interpret the roster.
 * @category Extraction
 */
export function schemaInventory<V extends Record<string, unknown>, P = NoProvenance>(
  options: SchemaInventoryOptions<V, P>,
): SchemaInventory {
  const { target, chat, model, maxTokens, groupDescriptions } = options;
  const schema = target.extractionSchema;
  const allKeys = collectionGroupKeys(schema);
  // The narrowing: a supplied list must name collection groups of this schema,
  // or the caller has mis-scoped it — fail at construction, where the author
  // is present, not at the route.
  const requested = options.groups ?? allKeys;
  for (const key of requested) {
    if (!allKeys.includes(key)) {
      throw new TypeError(
        `schemaInventory: "${key}" is not a collection group of "${target.name}" ` +
          `(its collection groups are: ${allKeys.length === 0 ? "none" : allKeys.join(", ")}) — ` +
          "the `groups` option narrows the roster to collection groups the schema declares.",
      );
    }
  }
  const keys = requested;
  const fallbackDescription = (key: string): string => `every recordable \`${key}\` row`;
  const described = keys.map((key) => {
    const explicit = groupDescriptions?.[key];
    const fromSchema = explicit ?? groupDescription(schema, key);
    return { key, description: fromSchema === "" ? fallbackDescription(key) : fromSchema };
  });

  const groupSchemas: Record<string, typeof rosterGroupSchema> = {};
  for (const { key } of described) groupSchemas[key] = rosterGroupSchema;

  const inventoryInstructions = buildInventoryInstructions(schema, described);
  // A caller-narrowed single group's wire name appends the key, so per-group
  // calls are distinguishable on the wire; the unscoped default keeps the
  // name it has always had, whatever the schema's collection count.
  const name =
    options.groups !== undefined && keys.length === 1
      ? `${target.name}-${keys[0]}-inventory`
      : `${target.name}-inventory`;
  assertWireSafeSchemaName(name, "schemaInventory");

  const rosterSchema: z.ZodType<Roster> = z.strictObject(groupSchemas);

  return {
    rosterSchema,
    inventoryInstructions,
    collectionGroups: keys,
    inventory: (transcript: string): Promise<InventoryCall> =>
      extractInventoryCall(
        {
          name,
          instructions: inventoryInstructions,
          schema: rosterSchema,
          chat,
          model,
          ...(maxTokens === undefined ? {} : { maxTokens }),
        },
        transcript,
      ),
    buildFillInstructions: renderFillInstructions,
  };
}
