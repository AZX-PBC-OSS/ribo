/**
 * @file The collection-row inventory — the schema walk that answers "what is
 * one row of each list?" for every reader of the schema.
 *
 * A collection's row rule lives on the array's element object: its
 * `.description()` serializes to the JSON Schema's `items.description`. That
 * text is the one definition of a row the whole pipeline shares — schema init
 * drafts it, the proposer reads it in the schema document, the extraction
 * prompts carry it, and inspect reports it — because the corpus manifest's
 * prompt instructions never reach the proposer, a row rule written only there
 * lets the two sides disagree about what a row is.
 *
 * **Same walk discipline as the leaf inventory.** Arrays are transparent (the
 * supported kind is arrays of objects), so a nested collection's path is
 * element-relative (`upgrades.components`, not `upgrades[].components`), and
 * unsupported shapes — a scalar array, a union, a record — are refused with
 * the same path-named error the derivation gives. Unlike the leaf walk, a
 * collection with no description is a FINDING, not a refusal: the entry
 * reports `description: undefined`, and the inspect report turns that into
 * its missing-row-description flag.
 */

import { z } from "zod";

import { childPath, stripOptionalNullable } from "../../provenance/field-path.js";

/**
 * One collection as the row rule's readers see it: its dot-path (arrays
 * transparent) and the element's description, when the schema states one.
 * @category Extraction
 */
export interface CollectionRowEntry {
  /** The collection's dot-path, arrays transparent — `upgrades`, `rooms.equipment`. */
  readonly path: string;
  /** The element object's description — the row rule. `undefined` when unstated. */
  readonly description?: string;
}

/** `shape[key]` for a key that came from `Object.keys(shape)` — narrowed once. */
const fieldAt = (shape: z.ZodObject["shape"], key: string): z.ZodType => shape[key] as z.ZodType;

/**
 * Walk a zod object schema, returning every collection (array of objects, at
 * any depth) as a {@link CollectionRowEntry}, in declaration order.
 *
 * Unsupported shapes — a scalar under an array, unions, records — are refused
 * with the same path-named error a derivation produces, naming those shapes
 * which the inventory only exists to report.
 * @category Extraction
 */
export function walkCollectionRows(schema: z.ZodObject): CollectionRowEntry[] {
  const out: CollectionRowEntry[] = [];
  walkFields(schema, "", out);
  return out;
}

const walkFields = (obj: z.ZodObject, path: string, out: CollectionRowEntry[]): void => {
  for (const key of Object.keys(obj.shape)) {
    walkField(fieldAt(obj.shape, key), childPath(path, key), out);
  }
};

const walkField = (field: z.ZodType, path: string, out: CollectionRowEntry[]): void => {
  const stripped = stripOptionalNullable(field);
  if (stripped instanceof z.ZodObject) {
    walkFields(stripped, path, out);
    return;
  }
  if (stripped instanceof z.ZodArray) {
    const element = stripOptionalNullable(stripped.element as z.ZodType);
    if (!(element instanceof z.ZodObject)) {
      throw new Error(
        `walkCollectionRows(): the array at "${path || "<root>"}" has a ` +
          `${element.constructor.name} element — a scalar array gives review no leaf ` +
          "fields to walk per instance, and review refuses it outright. Model the element " +
          "as an object.",
      );
    }
    out.push({ path, description: element.description });
    walkFields(element, path, out);
    return;
  }
  if (
    stripped instanceof z.ZodEnum ||
    stripped instanceof z.ZodLiteral ||
    stripped instanceof z.ZodString ||
    stripped instanceof z.ZodNumber ||
    stripped instanceof z.ZodBoolean
  ) {
    return;
  }
  throw new Error(
    `walkCollectionRows(): unsupported shape at "${path}" (${stripped.constructor.name}) — ` +
      "records and unions are refused here, the same shapes the derivation refuses.",
  );
};
