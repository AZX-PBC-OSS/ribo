import { z } from "zod";

import { childPath, stripOptionalNullable } from "./field-path.js";
import { extractedSchema, type Extracted } from "./provenance.js";

/**
 * `enveloped()` derives the **extraction schema** — what the model is asked to produce — from a
 * **patch schema** — what a host writes back. See `docs/roadmap/design/r1.5-field-shape-contracts-design.md`
 * §2.1–§3 for the full rationale; this is the summary needed to read the code below.
 *
 * A patch (`V`) is open and optional everywhere: every leaf is `X.nullable().optional()`, and
 * `resolveReview` omits a rejected leaf entirely, so the patch must tolerate a key being absent.
 * The extraction schema cannot be: `provenance.ts`'s anti-hallucination rule requires every key
 * present and nullable, so the model emits an explicit `null` rather than silently omitting a
 * field it never considered. `enveloped()` is the one place that gap is bridged: it walks a
 * patch's shape, strips the `.optional()`/`.nullable()` that make it a patch, wraps each leaf in
 * `extractedSchema`, and rebuilds every object — top-level and nested — as closed and required.
 *
 * The walk (this is the literal decision table, see design §3):
 *
 *   - `.optional()` / `.nullable()` wrapper, in either order, any number of times → unwrap and
 *     continue. This is the step that must happen BEFORE `extractedSchema`, not after: skipping it
 *     turns `X.nullable().optional()` into `value: X.nullable().nullable()` — a doubly-nullable
 *     leaf that can serialize to a nested `anyOf` in the JSON Schema, silently changing what the
 *     model is asked for. See `enveloped.test.ts`'s stripping tests, which assert on the JSON Schema
 *     string for exactly this reason — a zod-level assertion alone would not catch it.
 *   - a nested `z.ZodObject` → recurse, producing a closed, fully-required object of its own. This
 *     is NOT the same as wrapping the whole nested object in one envelope — a matrix of 11 named
 *     tests must stay 11 independently-reviewable envelopes, not one envelope over an object.
 *   - a `z.ZodArray` → recurse into its element schema, producing `z.array(envelopedElement)`. One
 *     `items` schema describes every element, so the property count does not grow with the number
 *     of instances. The array itself is NOT wrapped in one envelope — that would make the whole
 *     group a single un-reviewable field.
 *   - `z.ZodEnum`, `z.ZodLiteral`, `z.ZodString`, `z.ZodNumber`, `z.ZodBoolean` → `extractedSchema(leaf)`.
 *   - anything else — records, unions (including discriminated unions, and including a union of
 *     objects) — **throw**, naming the field path. These shapes become the JSON Schema sent in
 *     OpenAI strict structured-output mode, where an unsupported shape surfaces as an opaque API
 *     error far from its cause; throwing here, with the path, is strictly more useful than that.
 *
 * The two primitives of the walk — stripping the patch wrappers, and building the dotted path —
 * live in `field-path.ts` because `review.ts` walks the SAME patch schema to enumerate the leaves
 * a human reviews. The two walks must agree on what a wrapper is and on how a nested key becomes
 * a path, or review presents leaves the extraction never produced. `childPath` is also where the
 * two field-name shapes that would break the dotted-path model are refused.
 */

/** A patch or extraction shape's raw fields: the record `z.object({ ... })` is built from. */
type RawShape = Record<string, z.ZodType>;

/**
 * The leaf types `enveloped()` knows how to wrap. Matches design §3's decision table exactly —
 * this is an allowlist, not a denylist, so a zod type this table doesn't name (record, union, or
 * anything added to zod after this was written) falls through to the throw below rather than being
 * silently accepted.
 *
 * Known edge, not fixed here because design §3's table names KINDS, not constraint-free kinds:
 * `z.number().min(0)` is still `instanceof z.ZodNumber`, and `z.string().regex(...)` is still
 * `instanceof z.ZodString`, so both pass this allowlist and get wrapped — but both still emit
 * `minimum` / `pattern` into the JSON Schema, which `provenance.ts`'s rule 2 says OpenAI strict
 * mode rejects. This is the honest answer to "is any unsupported shape indistinguishable from a
 * supported one": the indistinguishable case is not across kinds (array vs. object vs. union are
 * all cleanly separable by `instanceof`) but *within* an allowed kind — a constrained `ZodString`/
 * `ZodNumber` cannot be told apart from an unconstrained one through the public surface used here.
 * `ribo-adapter-snuggpro/src/extraction-shape.test.ts`'s `assertStrictModeCompatible` is what
 * actually catches this today, downstream, on the real Snugg Pro field set.
 */
const isSupportedLeaf = (field: z.ZodType): boolean =>
  field instanceof z.ZodEnum ||
  field instanceof z.ZodLiteral ||
  field instanceof z.ZodString ||
  field instanceof z.ZodNumber ||
  field instanceof z.ZodBoolean;

/**
 * The unit a group's provenance is attached to. Three values, and the whole point of the option is
 * that the DERIVATION implements them — a hand-maintained mixed extraction schema already works
 * today, and drifting from its patch is the defect `enveloped()` exists to make impossible.
 *
 *   - `"leaf"` — the default, and byte-for-byte what this module has always produced: every leaf
 *     wrapped in `extractedSchema`, one `sourceSpan` per leaf.
 *   - `"row"` — leaves are plain (`X.nullable()`: the envelope's `value` without its wrapper) and
 *     ONE `sourceSpan` is added per row: the group object for a singleton group, each element for
 *     a collection, and each element of any array nested inside one (a nested array is a repeated
 *     record of its own, so it is its own row). A nested plain object belongs to the row it sits
 *     in and gets no span of its own.
 *   - `"none"` — plain leaves, no span anywhere.
 *
 * Two things are deliberately absent from a row. There is no `confidence`: the model is not asked
 * for one, `provenance.ts` records that it carries no discriminating signal, and every key added
 * is a key the model spends tokens on. And there is no per-leaf span — that is the measured reason
 * this option exists. A row span is one line of the transcript, which a model can quote verbatim;
 * a per-cell span is a fabrication risk (`claude-haiku-4-5` fabricated 37 % of per-cell citations
 * on a Manual J; per-row citations on a separate report's 15-leaf, 14-row table came back 14 of
 * 14 verbatim). The two are different documents and only the per-cell run names a model — the
 * unit of citation was fighting the model, not only the token budget.
 * @category Provenance
 */
export type ProvenanceGranularity = "leaf" | "row" | "none";

/** The granularity values a caller may name, checked at runtime for a JS caller's sake. */
const GRANULARITIES: readonly ProvenanceGranularity[] = ["leaf", "row", "none"];

/**
 * The key a row's citation is written under. Fixed rather than configurable: the split, review and
 * every consumer have to agree on it, and one name for one thing beats a knob nobody would turn.
 * @category Provenance
 */
export const ROW_SOURCE_SPAN_KEY = "sourceSpan";

/**
 * A per-group granularity declaration: top-level group key → granularity. A group absent from the
 * map keeps `"leaf"`, which is what makes the option additive for every existing caller.
 *
 * Keyed by TOP-LEVEL group key only. That is the unit `splitExtractionSchema` partitions on and
 * the unit review presents, so a granularity is a fact about a group rather than a third
 * addressing scheme nothing else speaks.
 * @category Provenance
 */
export type ProvenanceMap<T extends z.ZodObject> = Partial<
  Record<keyof T["shape"] & string, ProvenanceGranularity>
>;

/**
 * `enveloped`'s options.
 *
 * @category Provenance
 */
export interface EnvelopedOptions<P> {
  /** Per-group provenance granularity — see {@link ProvenanceGranularity}. */
  readonly provenance?: P;
}

/**
 * Envelope one field: a nested object recurses, an array recurses into its element, a supported
 * leaf is wrapped — or left plain, under a non-`"leaf"` granularity — and anything else throws.
 *
 * `isRow` says whether an object reaching here is a row unit (the group object itself, or an array
 * element) rather than a plain object nested inside one. Only a row unit gets a `sourceSpan`.
 */
const envelopeField = (
  field: z.ZodType,
  path: string,
  granularity: ProvenanceGranularity,
  isRow: boolean,
): z.ZodType => {
  const stripped = stripOptionalNullable(field);

  if (stripped instanceof z.ZodObject) {
    return envelopeObject(stripped, path, granularity, isRow);
  }

  if (stripped instanceof z.ZodArray) {
    // The element schema is the same for every array element, so one recursive call covers the
    // whole group. Passing the same `path` is intentional: the path is a schema-time diagnostic,
    // and array indices do not exist until data arrives. `envelopeObject` will still build dotted
    // leaf paths like `hvac.systemType` from this parent.
    //
    // The element IS a row — that is what an array element is — so `isRow` is true regardless of
    // what it was at the array's own position. That is what gives a collection nested inside a row
    // group its own citation instead of silently sharing its parent's.
    //
    // zod 4's `ZodArray.element` is typed as the core `$ZodType`; every schema in this codebase is
    // built through the classic API, so the cast to `z.ZodType` is a narrowing that reflects the
    // actual runtime value, not a loss of checking.
    //
    // Both descriptions survive: the array's own, and the element's — whose text is the row rule
    // every reader of the list (proposer, extractor, judge) must share.
    const element = envelopeField(stripped.element as z.ZodType, path, granularity, true);
    const array = z.array(element);
    return stripped.description === undefined ? array : array.describe(stripped.description);
  }

  if (isSupportedLeaf(stripped)) {
    // A plain leaf is the envelope's `value` without the envelope, and still nullable:
    // `provenance.ts`'s anti-hallucination rule is about the model emitting an explicit `null`
    // rather than omitting a key, and that rule does not depend on where the citation sits.
    return granularity === "leaf" ? extractedSchema(stripped) : stripped.nullable();
  }

  throw new Error(
    `enveloped(): unsupported shape at "${path}" (${stripped.constructor.name}). ` +
      "Only enum, literal, string, number, boolean, nested objects and arrays can be enveloped — " +
      "records and unions (including a union of objects) cannot be expressed in " +
      "OpenAI strict structured-output mode.",
  );
};

/**
 * Envelope every field of an object, and close the object regardless of whether the source was
 * open. `z.strictObject` is applied fresh to the newly-built shape rather than inherited from
 * `obj` — rebuilding a zod object from a shape does NOT preserve the source's strictness (see
 * `enveloped.test.ts` / the task report for how this was confirmed), so every level must
 * re-declare `strict` explicitly or a patch's openness would leak into the extraction schema.
 *
 * Under `"row"` granularity a row unit gains one `sourceSpan`, appended AFTER the group's own
 * leaves: strict structured output emits properties in schema order, so the model states the row's
 * values and then quotes the line it read them off — the same value-then-citation order
 * `extractedSchema` puts a leaf's own span in.
 */
/**
 * `shape[key]` for a key that came from `Object.keys(shape)`.
 *
 * A bare `z.ZodObject`'s `.shape` indexes to `any`, so every call site otherwise suppresses
 * `no-unsafe-argument` and repeats the same justification. The key came from the shape's own
 * keys, so the value is a `ZodType` by construction — narrowed once here instead.
 */
const fieldAt = (shape: z.ZodObject["shape"], key: string): z.ZodType => shape[key] as z.ZodType;

const envelopeObject = (
  obj: z.ZodObject,
  path: string,
  granularity: ProvenanceGranularity,
  isRow: boolean,
): z.ZodObject => {
  const shape = obj.shape;
  const enveloped: RawShape = {};
  for (const key of Object.keys(shape)) {
    enveloped[key] = envelopeField(fieldAt(shape, key), childPath(path, key), granularity, false);
  }
  if (granularity === "row" && isRow) {
    if (Object.hasOwn(enveloped, ROW_SOURCE_SPAN_KEY)) {
      throw new Error(
        `enveloped(): the row at "${path === "" ? "<root>" : path}" already declares a ` +
          `"${ROW_SOURCE_SPAN_KEY}" field, so row provenance cannot add its own without ` +
          "overwriting it. Rename the field, or give the group a different granularity.",
      );
    }
    enveloped[ROW_SOURCE_SPAN_KEY] = z.string().nullable();
  }
  // The object's own description survives the rebuild — a collection element's
  // description is the row rule the whole pipeline shares.
  const rebuilt = z.strictObject(enveloped);
  return obj.description === undefined ? rebuilt : rebuilt.describe(obj.description);
};

/**
 * Refuse a granularity that cannot be honoured, naming the group.
 *
 * Both cases are otherwise SILENT. An unknown group key is a typo that leaves the group at
 * `"leaf"` — a schema several times the size the caller asked for, and hundreds of citations
 * nobody wanted, with nothing to say so. `"row"` on a top-level leaf has no row object to hang the
 * span on, so the granularity would simply not happen.
 * @category Provenance
 */
export const validateProvenance = (
  values: z.ZodObject,
  provenance: Readonly<Record<string, ProvenanceGranularity>>,
  // Named so the thrown message blames the caller's entry point. `buildReviewRequest` reuses this
  // check, and a JS caller told `enveloped():` would go looking in the wrong place.
  caller = "enveloped()",
): void => {
  const shape = values.shape;
  for (const [key, granularity] of Object.entries(provenance)) {
    if (!GRANULARITIES.includes(granularity)) {
      throw new Error(
        `${caller}: unknown provenance granularity "${String(granularity)}" for group "${key}"` +
          ` — expected one of ${GRANULARITIES.map((g) => `"${g}"`).join(", ")}.`,
      );
    }
    if (!Object.hasOwn(shape, key)) {
      throw new Error(
        `${caller}: provenance names group "${key}", which is not a top-level property of the ` +
          `values schema. Its groups are: ${Object.keys(shape).join(", ")}.`,
      );
    }
    if (granularity !== "row") continue;
    const stripped = stripOptionalNullable(fieldAt(shape, key));
    const candidate =
      stripped instanceof z.ZodArray
        ? stripOptionalNullable(stripped.element as z.ZodType)
        : stripped;
    if (!(candidate instanceof z.ZodObject)) {
      throw new Error(
        `${caller}: "row" provenance on group "${key}" needs an object (or an array of them) ` +
          'to hang the row\'s sourceSpan on, but that group is a leaf. Use "none" if the leaf ' +
          "should carry no provenance.",
      );
    }
  }
};

/**
 * Strip zod's optional/nullable wrapper off a raw-shape field type, matching
 * {@link stripOptionalNullable} at the type level.
 */
type StripWrapper<X extends z.ZodType> =
  X extends z.ZodOptional<infer Inner extends z.ZodType>
    ? StripWrapper<Inner>
    : X extends z.ZodNullable<infer Inner extends z.ZodType>
      ? StripWrapper<Inner>
      : X;

/**
 * The type-level mirror of {@link envelopeField}: one field of the patch (after stripping wrappers)
 * becomes either a closed required envelope object, an array of enveloped elements, or a single leaf
 * envelope. This is what makes `enveloped()`'s return type shape-preserving — see the file header
 * and the task report's discrimination probe for why a bare `z.ZodObject` return would silently stop
 * type-checking every field.
 */
type EnvelopedField<T extends z.ZodType, G extends ProvenanceGranularity, IsRow extends boolean> =
  StripWrapper<T> extends z.ZodObject<infer Inner extends RawShape>
    ? z.ZodObject<WithRowSpan<InheritedShape<Inner, G>, G, IsRow>, z.core.$strict>
    : StripWrapper<T> extends z.ZodArray<infer E extends z.ZodType>
      ? z.ZodArray<EnvelopedField<E, G, true>>
      : G extends "leaf"
        ? ReturnType<typeof extractedSchema<StripWrapper<T>>>
        : z.ZodNullable<StripWrapper<T>>;

/**
 * The mirror of {@link envelopeObject}'s row-span step: under `"row"` granularity a ROW UNIT gains
 * one nullable string span, and no other object does.
 *
 * `IsRow` is the type-level copy of {@link envelopeField}'s parameter of the same name, and it has
 * to be carried rather than assumed: the group object and every array element are rows, while a
 * plain object nested inside one belongs to the row it sits in. A type that granted that nested
 * object a span would describe a schema the runtime rejects as an extra key — a mismatch nothing
 * else in the derivation would report, since the runtime is the half that is actually parsed.
 */
type WithRowSpan<
  S extends RawShape,
  G extends ProvenanceGranularity,
  IsRow extends boolean,
> = G extends "row" ? (IsRow extends true ? S & { sourceSpan: z.ZodNullable<z.ZodString> } : S) : S;

/**
 * Every field of a nested shape at its parent's granularity — granularity is per GROUP — and none
 * of them a row: only an array element or the group object itself is, which is why those are the
 * two places `true` is passed.
 */
type InheritedShape<S extends RawShape, G extends ProvenanceGranularity> = {
  [K in keyof S]: EnvelopedField<S[K], G, false>;
};

/**
 * The granularity declared for one top-level key, or `"leaf"` when the map does not name it.
 *
 * `NonNullable` is load-bearing: {@link ProvenanceMap} is `Partial`, so a map typed against it
 * (rather than inferred from a literal) carries `| undefined` on every value, and a bare
 * `P[K] extends ProvenanceGranularity` would read that union as "no" and silently collapse every
 * declared group back to `"leaf"`.
 */
type GranularityOf<P, K extends PropertyKey> = K extends keyof P
  ? NonNullable<P[K]> extends ProvenanceGranularity
    ? NonNullable<P[K]>
    : "leaf"
  : "leaf";

type EnvelopedShape<S extends RawShape, P> = {
  [K in keyof S]: EnvelopedField<S[K], GranularityOf<P, K>, true>;
};

/**
 * The default `P`: a map with no keys, so `GranularityOf` answers `"leaf"` for every group.
 *
 * `Record<never, ProvenanceGranularity>` rather than `Record<string, never>`, which looks
 * equivalent and is not: the latter's `keyof` is `string`, so every key would match and resolve to
 * `never`, which extends `ProvenanceGranularity` and would make the default granularity `never`.
 * @category Provenance
 */
export type NoProvenance = Record<never, ProvenanceGranularity>;

/**
 * Derive the extraction schema from a patch schema: every leaf wrapped in `extractedSchema`
 * (after stripping the `.optional()`/`.nullable()` that make it a patch leaf), every nested object
 * recursed rather than swallowed into one envelope, and the whole thing closed and fully required
 * at every level. See the file header for the full walk and rationale.
 *
 * This is the ONE supported way to build a `ToolAdapter`'s `extractionSchema`. R1.5 Task 3 switched
 * `ToolAdapter` to declare a patch as `schema` and derive `extractionSchema` through this function;
 * declaring the two by hand is how they drifted apart unnoticed, which is the defect R1.5 exists to
 * fix. `ribo-adapter-snuggpro`'s `snuggExtractionSchema` is the real instance, and its derivation is
 * pinned byte-for-byte against a frozen JSON Schema fixture by that package's
 * `extraction-shape.test.ts`.
 * @category Provenance
 */
export const enveloped = <T extends z.ZodObject, const P extends ProvenanceMap<T> = NoProvenance>(
  values: T,
  options?: EnvelopedOptions<P>,
): z.ZodObject<EnvelopedShape<T["shape"], P>, z.core.$strict> => {
  const provenance = (options?.provenance ?? {}) as Readonly<Record<string, ProvenanceGranularity>>;
  validateProvenance(values, provenance);
  const shape = values.shape;
  const derived: RawShape = {};
  for (const key of Object.keys(shape)) {
    // The group object itself is a row unit under `"row"`; a collection's array branch overrides
    // this to per-element, which is why `isRow` is set here rather than only inside the walk.
    derived[key] = envelopeField(
      fieldAt(shape, key),
      childPath("", key),
      provenance[key] ?? "leaf",
      true,
    );
  }
  return z.strictObject(derived) as z.ZodObject<EnvelopedShape<T["shape"], P>, z.core.$strict>;
};

/**
 * The plain-value-space counterpart to `enveloped`: given the inferred type of a patch
 * (optional/nullable leaves included), compute the inferred type of its derived extraction
 * schema. `NonNullable` strips the leaf's `| null | undefined` before deciding whether it is a
 * nested object or a leaf, mirroring {@link stripOptionalNullable} at the type level — without it,
 * a leaf's `| undefined` would distribute across the conditional and produce a stray extra branch
 * rather than the single `Extracted<X>` the runtime actually produces.
 *
 * This is `ToolAdapter<V, C>`'s `extractionSchema: ZodType<Enveloped<V>>` from Task 3's design
 * (`r1.5-field-shape-contracts-design.md` §2.3) — kept here because it is defined in terms of
 * `Extracted`, which this file already imports, and because it is the type Task 3 needs at the
 * `ToolAdapter` boundary, not a type internal to `enveloped()` itself. It is deliberately a
 * separate mechanism from {@link EnvelopedShape}: that type operates in zod-schema space to keep
 * `enveloped()`'s own return type shape-preserving, while `Enveloped<V>` operates on the plain
 * inferred value shape. Testing `Enveloped<V>` alone does not exercise `EnvelopedShape`, or vice
 * versa — see `enveloped.test.ts`'s type-level test, which goes through
 * `z.infer<ReturnType<typeof enveloped<...>>>` specifically because this alias would not catch a
 * shape-losing return type on its own.
 *
 * `-?` on the mapped key is required, not decorative. `[K in keyof V]` over a bare type parameter
 * is a *homomorphic* mapped type, which by default copies the `?` (and `readonly`) modifiers from
 * `V` verbatim onto the result. `V` is a patch by construction (design §2.1), so every one of its
 * keys — including every nested key — already carries `?`; without `-?` here, `Enveloped<V>` would
 * silently inherit that optionality and every key of the "closed and required at every level"
 * extraction schema (design §2.2) would type as possibly-`undefined`.
 *
 * `readonly` IS kept, deliberately, even though `z.infer<ReturnType<typeof enveloped<...>>>` (the
 * function's real inferred return type) never carries it — nothing in `enveloped()`'s
 * implementation calls `.readonly()`. Every sibling field-map type in this package is explicitly
 * `readonly` regardless of its leaf's own mutability — `ReviewFields` and `FieldDecisions`
 * (`review.ts`) do the same over their leaf paths. `Enveloped<V>` sits at the identical
 * public boundary (`ToolAdapter.extractionSchema: ZodType<Enveloped<V>>`) and keeping `readonly`
 * here is what makes it consistent with that convention rather than the one silently-mutable
 * exception, discoverable only by reading this comment.
 *
 * That `readonly` is exactly what a plain structural `extends` check cannot see — TypeScript's
 * `extends` relation ignores the `readonly` modifier entirely, so a *mutual* `extends` against the
 * real return type (used in `enveloped.test.ts` instead of `toEqualTypeOf`, specifically so this
 * alias still cannot silently drift from what `enveloped()` actually returns) is blind to whether
 * `readonly` is present or absent. `enveloped.test.ts` therefore carries a second, narrow
 * assertion — a `@ts-expect-error` on an attempted property reassignment — that exists purely to
 * pin `readonly` itself, since nothing else in this file's test suite can.
 */

/** The element type of a readonly or mutable array, used by {@link Enveloped}. */
type ArrayElement<A> = A extends readonly (infer E)[] ? E : never;

/** @category Provenance */
export type Enveloped<V, P = NoProvenance> = {
  readonly [K in keyof V]-?: EnvelopedValue<NonNullable<V[K]>, GranularityOf<P, K>, true>;
};

/**
 * One field of {@link Enveloped}, at its GROUP's granularity — the value-space mirror of
 * {@link EnvelopedField}.
 *
 * Split out of `Enveloped` rather than left as a self-recursive branch of it because the two
 * recursions are different: `Enveloped` looks a granularity up per top-level key, while everything
 * below a group inherits that group's. A nested object that recursed back through `Enveloped`
 * would re-look-up its own keys against the top-level map and, for a group whose leaf happened to
 * share a top-level group's name, silently switch granularity mid-tree.
 */
type EnvelopedValue<X, G extends ProvenanceGranularity, IsRow extends boolean> = [X] extends [
  readonly unknown[],
]
  ? EnvelopedValue<NonNullable<ArrayElement<X>>, G, true>[]
  : [X] extends [object]
    ? RowSpanned<
        { readonly [K in keyof X]-?: EnvelopedValue<NonNullable<X[K]>, G, false> },
        G,
        IsRow
      >
    : G extends "leaf"
      ? Extracted<X>
      : X | null;

/** {@link WithRowSpan} in value space, carrying the same `IsRow` for the same reason. */
type RowSpanned<O, G extends ProvenanceGranularity, IsRow extends boolean> = G extends "row"
  ? IsRow extends true
    ? O & { readonly sourceSpan: string | null }
    : O
  : O;
