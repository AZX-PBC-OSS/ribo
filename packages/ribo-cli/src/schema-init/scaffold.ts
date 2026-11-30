/**
 * @file Deterministic corpus scaffolding over the exact drafted schema bytes
 * and the samples' original inputs. No answer or prompt content is inferred.
 */
import { isAbsolute } from "node:path";

import { CorpusCaseSchema } from "../corpus/case.js";
import { CorpusManifestSchema } from "../corpus/manifest.js";
import type { CorpusProvenance } from "../corpus/manifest.js";
import { convertDocument } from "../inspect/convert.js";
import { walkFieldInventory } from "../inspect/field-inventory.js";
import { OperatorError } from "../operator/error.js";
import { writeOperatorDirectoryOutput } from "../operator/output.js";
import type {
  OperatorDirectoryEntry,
  OperatorDirectoryOutputResult,
  WriteOperatorDirectoryOutputOptions,
} from "../operator/output.js";
import type { SchemaInitNodeDeclaration, SchemaInitProposal } from "./proposal.js";
import type { SchemaInitOpenApiObject } from "./render.js";
import type { SchemaInitSample } from "./samples.js";
import { indexSchemaInitSamples } from "./validate.js";

/** The operator's explicit corpus identity; drafting never chooses either value. */
export interface SchemaInitCorpusMetadata {
  readonly name: string;
  readonly provenance: CorpusProvenance;
}

const faultMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Serialize once, then prove the serialized document still walks through inspect. */
export function serializeSchemaInitDocument(document: SchemaInitOpenApiObject): string {
  const artifact = `${JSON.stringify(document, null, 2)}\n`;
  try {
    const reparsed = JSON.parse(artifact) as unknown;
    walkFieldInventory(convertDocument(reparsed));
  } catch (error) {
    throw new OperatorError(
      `schema init's final serialized output failed validation: ${faultMessage(error)} ` +
        "(no schema or corpus destination was written)",
    );
  }
  return artifact;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function safePart(value: string, label: string): string {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    isAbsolute(value)
  ) {
    throw new OperatorError(
      `the schema-init ${label} "${value}" cannot be used as a corpus file name ` +
        "(fix: rename the input so it is one safe path component)",
    );
  }
  return value;
}

function caseEntries(sample: SchemaInitSample): readonly OperatorDirectoryEntry[] {
  const id = safePart(sample.name, "sample name");
  // The published corpus must load, and the loader refuses a duplicate input
  // file — so the scaffold refuses it here, before staging anything.
  const files = new Set<string>();
  for (const input of sample.inputs) {
    if (files.has(input.file)) {
      throw new OperatorError(
        `the schema-init sample "${id}" declares the input file "${input.file}" twice — ` +
          "each file may appear once in a case's inputs (fix: drop the duplicate entry)",
      );
    }
    files.add(input.file);
  }
  const inputs = sample.inputs.map((input) => {
    const file = safePart(input.file, `sample "${id}" input file`);
    const capture = input.capture;
    if (input.kind === "document" && capture === undefined) {
      throw new OperatorError(
        `the schema-init document sample "${id}" has no capture metadata; scaffolding never invents it`,
      );
    }
    return {
      file,
      kind: input.kind,
      ...(input.kind === "document"
        ? {
            capture: {
              capturedAt: capture!.capturedAt,
              pageCount: capture!.pageCount,
            },
          }
        : {}),
    };
  });
  const caseFile = CorpusCaseSchema.parse({ id, inputs, expected: {} });
  return [
    { path: `${id}/case.json`, contents: json(caseFile) },
    ...sample.inputs.map((input) => ({ path: `${id}/${input.file}`, contents: input.bytes })),
  ];
}

/**
 * The leaf paths the draft marked free text, in declaration order. Only the
 * marks the model actually made are collected; nothing is inferred.
 * @param proposal - The validated draft proposal.
 * @returns The free-text leaf paths, in declaration order.
 */
export function freeTextLeafPaths(proposal: SchemaInitProposal): readonly string[] {
  const out: string[] = [];
  const walk = (node: SchemaInitNodeDeclaration, path: string): void => {
    if (node.kind === "object") {
      for (const property of node.properties) {
        walk(property.node, path.length === 0 ? property.name : `${path}.${property.name}`);
      }
      return;
    }
    if (node.kind === "collection") {
      for (const property of node.items.properties) {
        walk(property.node, `${path}.${property.name}`);
      }
      return;
    }
    if (node.freeText === true) out.push(path);
  };
  walk(proposal.root, "");
  return out;
}

/** Build the complete staged tree from explicit metadata and loaded source records. */
export function schemaInitCorpusEntries(
  artifact: string,
  samples: readonly SchemaInitSample[],
  metadata: SchemaInitCorpusMetadata,
  proposal?: SchemaInitProposal,
): readonly OperatorDirectoryEntry[] {
  indexSchemaInitSamples(samples);
  if (metadata.name.trim().length === 0) {
    throw new OperatorError("the corpus name must not be empty (fix: pass --corpus-name)");
  }
  const freeText = proposal === undefined ? [] : freeTextLeafPaths(proposal);
  const manifest = CorpusManifestSchema.parse({
    name: metadata.name,
    schema: "schema.json",
    provenance: metadata.provenance,
    prompt: { instructions: "" },
    ...(freeText.length === 0 ? {} : { scoring: { freeText: [...freeText] } }),
  });
  const ordered = [...samples].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  // Case folders that differ only by letter case collide on case-insensitive filesystems.
  const folded = new Map<string, string>();
  for (const sample of ordered) {
    const key = sample.name.toLowerCase();
    const other = folded.get(key);
    if (other !== undefined) {
      throw new OperatorError(
        `the schema-init samples "${other}" and "${sample.name}" differ only by letter case and ` +
          "would collide as corpus case folders (fix: rename one of the inputs)",
      );
    }
    folded.set(key, sample.name);
  }
  return [
    { path: "schema.json", contents: artifact },
    { path: "manifest.json", contents: json(manifest) },
    ...ordered.flatMap(caseEntries),
  ];
}

/** Directory output dependencies plus diagnostics emitted after publication. */
export interface WriteSchemaInitCorpusOptions extends WriteOperatorDirectoryOutputOptions {
  readonly review?: string;
}

/** Publish a complete corpus through the shared all-or-nothing directory port. */
export async function writeSchemaInitCorpus(
  out: string,
  artifact: string,
  samples: readonly SchemaInitSample[],
  metadata: SchemaInitCorpusMetadata,
  options: WriteSchemaInitCorpusOptions = {},
  proposal?: SchemaInitProposal,
): Promise<OperatorDirectoryOutputResult> {
  return writeOperatorDirectoryOutput(
    {
      out,
      entries: schemaInitCorpusEntries(artifact, samples, metadata, proposal),
      ...(options.review === undefined ? {} : { review: options.review }),
    },
    options,
  );
}
