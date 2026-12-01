/**
 * @file The flat wire format `ribo schema init` drafts in, and the assembly
 * that turns it back into the declaration tree. The model writes two flat
 * lists — groups and fields — because the nested declaration tree made real
 * models miscount closing braces and its oneOf/$ref schema was refused by
 * strict structured output (ADR 0060). The tree stays the internal language:
 * validation, rendering and scaffolding are unchanged downstream.
 */
import { z } from "zod";

import type {
  SchemaInitCollectionDeclaration,
  SchemaInitEnumMember,
  SchemaInitEvidence,
  SchemaInitLeafDeclaration,
  SchemaInitObjectDeclaration,
  SchemaInitPropertyDeclaration,
  SchemaInitProposal,
} from "./proposal.js";

/** One declared group: the root group's path is empty, a collection group's final segment ends in []. */
export interface SchemaInitFlatGroup {
  readonly path: string;
  readonly description: string;
}

/** One declared leaf, named by its full dotted path. */
export interface SchemaInitFlatField {
  readonly path: string;
  readonly kind: SchemaInitLeafDeclaration["kind"];
  readonly description: string;
  readonly evidence: SchemaInitEvidence;
  readonly optional?: boolean;
  readonly format?: "date";
  readonly freeText?: boolean;
  readonly enum?: readonly SchemaInitEnumMember[];
}

/** The model's whole flat reply. */
export interface SchemaInitFlatProposal {
  readonly groups: readonly SchemaInitFlatGroup[];
  readonly fields: readonly SchemaInitFlatField[];
}

const nonEmpty = (label: string) =>
  z
    .string()
    .min(1, `${label} must not be empty`)
    .refine((value) => value.trim().length > 0, `${label} must not be whitespace only`);

const evidenceSchema = z.strictObject({
  source: nonEmpty("evidence source"),
  quote: nonEmpty("evidence quote"),
});

const flatGroupSchema = z.strictObject({
  path: z.string(),
  description: nonEmpty("group description"),
});

const flatFieldSchema = z.strictObject({
  path: z.string(),
  kind: z.enum(["string", "number", "boolean"]),
  description: nonEmpty("field description"),
  evidence: evidenceSchema,
  optional: z.boolean().optional(),
  format: z.literal("date").optional(),
  freeText: z.boolean().optional(),
  enum: z
    .array(
      z.strictObject({
        value: nonEmpty("enum value"),
        evidence: evidenceSchema,
      }),
    )
    .min(1, "enum must have at least one evidenced member")
    .optional(),
});

/** The strict trust-boundary parser for one flat model reply. */
export const schemaInitFlatProposalSchema = z.strictObject({
  groups: z.array(flatGroupSchema),
  fields: z.array(flatFieldSchema),
});

const evidenceWire = {
  type: "object",
  additionalProperties: false,
  required: ["source", "quote"],
  properties: { source: { type: "string" }, quote: { type: "string" } },
} as const;

const enumMemberWire = {
  type: "object",
  additionalProperties: false,
  required: ["value", "evidence"],
  properties: { value: { type: "string" }, evidence: evidenceWire },
} as const;

/**
 * The wire JSON Schema for a flat reply. Deliberately strict-compatible
 * (ADR 0060): no `oneOf`, no `$ref` recursion, no top-level `$schema`, every
 * object closed with all properties required, and the members the parser
 * treats as optional carried as type unions with null — the model sends them
 * as null and {@link dropOptionalNulls} strips them before parsing.
 */
export const schemaInitFlatProposalJsonSchema: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["groups", "fields"],
  properties: {
    groups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "description"],
        properties: { path: { type: "string" }, description: { type: "string" } },
      },
    },
    fields: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "path",
          "kind",
          "description",
          "evidence",
          "optional",
          "format",
          "freeText",
          "enum",
        ],
        properties: {
          path: { type: "string" },
          kind: { type: "string", enum: ["string", "number", "boolean"] },
          description: { type: "string" },
          evidence: evidenceWire,
          optional: { type: ["boolean", "null"] },
          format: { type: ["string", "null"], enum: ["date", null] },
          freeText: { type: ["boolean", "null"] },
          enum: { type: ["array", "null"], items: enumMemberWire },
        },
      },
    },
  },
};

/** One parsed path segment: a name and whether it names a collection. */
interface Segment {
  readonly name: string;
  readonly collection: boolean;
}

/** A segment is a non-empty name without dots or brackets, optionally ending in the pair `[]`. */
const SEGMENT = /^[^.[\]]+(?:\[\])?$/;

const parseSegments = (path: string): readonly Segment[] | null => {
  if (path === "") return [];
  const segments: Segment[] = [];
  for (const raw of path.split(".")) {
    if (!SEGMENT.test(raw)) return null;
    const collection = raw.endsWith("[]");
    segments.push({ name: collection ? raw.slice(0, -"[]".length) : raw, collection });
  }
  return segments;
};

const pathOf = (segments: readonly Segment[]): string =>
  segments.map((segment) => segment.name + (segment.collection ? "[]" : "")).join(".");

/** The result of assembling one flat reply into the declaration tree. */
export type SchemaInitFlatAssembly =
  | { readonly success: true; readonly proposal: SchemaInitProposal }
  | { readonly success: false; readonly problems: readonly string[] };

/**
 * Assemble a flat reply into the declaration tree, preserving declaration
 * order: every group's members are assembled in the fields list's order, a
 * sub-group sitting where the first field beneath it sits. Every problem is
 * named — undeclared parents, duplicate paths, a path that is both a group
 * and a field, an empty group, a malformed segment — so the repair loop can
 * quote it back.
 */
export function assembleSchemaInitFlat(flat: SchemaInitFlatProposal): SchemaInitFlatAssembly {
  const problems: string[] = [];

  interface DeclaredGroup {
    readonly segments: readonly Segment[];
    readonly description: string;
    readonly at: string;
  }
  interface DeclaredField {
    readonly segments: readonly Segment[];
    readonly leaf: SchemaInitLeafDeclaration;
    readonly at: string;
    readonly index: number;
  }
  const groups = new Map<string, DeclaredGroup>();
  const fields = new Map<string, DeclaredField>();

  for (const [index, group] of flat.groups.entries()) {
    const at = `groups.${index}.path`;
    if (group.path === "") {
      if (groups.has(""))
        problems.push(`${at}: duplicate group path "" — the root group is declared once`);
      else groups.set("", { segments: [], description: group.description, at });
      continue;
    }
    const segments = parseSegments(group.path);
    if (segments === null) {
      problems.push(
        `${at}: malformed path ${JSON.stringify(group.path)} — a group path is dot-separated ` +
          "segments, each a name that may end in [] only as the final segment",
      );
      continue;
    }
    if (groups.has(group.path)) {
      problems.push(`${at}: duplicate path ${JSON.stringify(group.path)}`);
      continue;
    }
    if (fields.has(group.path)) {
      problems.push(`${at}: ${JSON.stringify(group.path)} is declared as both a group and a field`);
      continue;
    }
    groups.set(group.path, { segments, description: group.description, at });
  }

  for (const [index, field] of flat.fields.entries()) {
    const at = `fields.${index}.path`;
    const segments = parseSegments(field.path);
    if (segments === null || segments.length === 0) {
      problems.push(
        `${at}: malformed path ${JSON.stringify(field.path)} — a field path is a non-empty ` +
          "dot-separated path whose segments are names that may end in [], never the field itself",
      );
      continue;
    }
    if (segments.at(-1)!.collection) {
      problems.push(
        `${at}: malformed path ${JSON.stringify(field.path)} — a field is a leaf, so its final ` +
          "segment must not end in []",
      );
      continue;
    }
    if (fields.has(field.path)) {
      problems.push(`${at}: duplicate path ${JSON.stringify(field.path)}`);
      continue;
    }
    if (groups.has(field.path)) {
      problems.push(`${at}: ${JSON.stringify(field.path)} is declared as both a group and a field`);
      continue;
    }
    const {
      path: _path,
      kind,
      description,
      evidence,
      optional,
      format,
      freeText,
      enum: members,
    } = field;
    fields.set(field.path, {
      segments,
      at,
      index,
      leaf: {
        kind,
        description,
        evidence,
        ...(optional === undefined ? {} : { optional }),
        ...(format === undefined ? {} : { format }),
        ...(freeText === undefined ? {} : { freeText }),
        ...(members === undefined ? {} : { enum: members }),
      },
    });
  }

  for (const [path, group] of groups) {
    if (path === "") continue;
    const parent = pathOf(group.segments.slice(0, -1));
    if (!groups.has(parent)) {
      problems.push(
        `${group.at}: group ${JSON.stringify(path)} has no declared parent group ` +
          `${JSON.stringify(parent)}`,
      );
    }
  }
  for (const [path, field] of fields) {
    const parent = pathOf(field.segments.slice(0, -1));
    if (!groups.has(parent)) {
      problems.push(
        `${field.at}: field ${JSON.stringify(path)} has no declared parent group ` +
          `${JSON.stringify(parent)}`,
      );
    }
  }

  // A group's assembly position is the fields list position of the first field
  // anywhere beneath it, so declaration order survives the flattening.
  const position = new Map<string, number>();
  for (const field of fields.values()) {
    for (let cut = 0; cut < field.segments.length; cut++) {
      const ancestor = pathOf(field.segments.slice(0, cut));
      const known = position.get(ancestor);
      if (known === undefined || field.index < known) position.set(ancestor, field.index);
    }
  }
  for (const [path, group] of groups) {
    if (!position.has(path)) {
      problems.push(
        `${group.at}: group ${path === "" ? '"" (the root)' : JSON.stringify(path)} is empty — ` +
          "every group must hold at least one field somewhere beneath it",
      );
    }
  }

  if (problems.length > 0) return { success: false, problems };
  if (!groups.has("")) {
    return {
      success: false,
      problems: [
        "groups: the root group is missing — declare a group whose path is the empty string",
      ],
    };
  }

  const buildObject = (groupPath: string): SchemaInitObjectDeclaration => {
    const group = groups.get(groupPath)!;
    const children: { readonly at: number; readonly property: SchemaInitPropertyDeclaration }[] =
      [];
    for (const field of fields.values()) {
      if (pathOf(field.segments.slice(0, -1)) === groupPath) {
        children.push({
          at: field.index,
          property: { name: field.segments.at(-1)!.name, node: field.leaf },
        });
      }
    }
    for (const [path, child] of groups) {
      if (path !== "" && pathOf(child.segments.slice(0, -1)) === groupPath) {
        children.push({
          at: position.get(path)!,
          property: { name: child.segments.at(-1)!.name, node: buildNode(path, child) },
        });
      }
    }
    children.sort((a, b) => a.at - b.at);
    return {
      kind: "object",
      description: group.description,
      properties: children.map((c) => c.property),
    };
  };

  const buildNode = (
    groupPath: string,
    group: DeclaredGroup,
  ): SchemaInitObjectDeclaration | SchemaInitCollectionDeclaration => {
    if (group.segments.at(-1)!.collection) {
      // The flat format carries one description per group — the row rule — so
      // the collection and its items object share it (ADR 0057's rule, stated once).
      return { kind: "collection", description: group.description, items: buildObject(groupPath) };
    }
    return buildObject(groupPath);
  };

  return { success: true, proposal: { root: buildObject("") } };
}
