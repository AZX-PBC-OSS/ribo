/**
 * @file Schema-init corpus scaffolds: exact source bytes and metadata, with
 * all-or-nothing publication through the shared operator output port.
 */
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { loadCorpus } from "./corpus.js";
import { caseTextOf, joinCaseInputTexts } from "./eval/case-text.js";
import { documentTextKey } from "./eval/documents.js";
import { OperatorError } from "./operator/error.js";
import { toSchemaInitFlatReply } from "./test-support/flat-reply.js";
import type { OperatorDirectoryFileSystem } from "./operator/output.js";
import { defaultOperatorDirectoryFileSystem } from "./operator/output.js";
import { serializeSchemaInitDocument, writeSchemaInitCorpus } from "./schema-init/scaffold.js";
import { loadSchemaInitSamples } from "./schema-init/samples.js";
import { runSchemaInitCommand } from "./schema-init/command.js";
import type { SchemaInitSample, SchemaInitSampleInput } from "./schema-init/samples.js";

const document = {
  type: "object" as const,
  description: "A drafted audit.",
  properties: {
    address: { type: "string" as const, description: "The street address." },
  },
  required: ["address"],
  additionalProperties: false as const,
};

const textBytes = new TextEncoder().encode("Address: 1 Main Street\n");
const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 1, 7, 10, 0, 255]);
const capture = {
  id: "service-sheet",
  kind: "document" as const,
  mimeType: "application/pdf",
  ctx: {},
  capturedAt: "2026-02-11T08:15:00Z",
  pageCount: 7,
};
const input = (
  name: string,
  file: string,
  kind: SchemaInitSampleInput["kind"],
  text: string,
  bytes: Uint8Array,
  withCapture?: typeof capture,
) => ({
  path: `/inputs/${name}/${file}`,
  file,
  kind,
  text,
  bytes,
  ...(withCapture === undefined ? {} : { capture: withCapture }),
});
const samples: readonly SchemaInitSample[] = [
  {
    name: "field-notes",
    inputs: [
      input(
        "field-notes",
        "field-notes.txt",
        "text",
        new TextDecoder().decode(textBytes),
        textBytes,
      ),
    ],
    text: "",
  },
  {
    name: "service-sheet",
    inputs: [input("service-sheet", "input.pdf", "document", "Chain replaced", pdfBytes, capture)],
    text: "",
  },
].map((sample) => ({ ...sample, text: joinCaseInputTexts(sample.inputs) }));

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ribo-schema-init-scaffold-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const corpusPath = (): string => join(directory, "draft-corpus");

async function assertNoStaging(): Promise<void> {
  expect((await readdir(directory)).filter((name) => name.includes(".ribo-"))).toEqual([]);
}

test("a scaffold is loadCorpus-compatible and preserves the exact schema, inputs and capture metadata", async () => {
  const artifact = serializeSchemaInitDocument(document);
  const destination = corpusPath();

  const result = await writeSchemaInitCorpus(destination, artifact, samples, {
    name: "Operator named corpus",
    provenance: "real",
  });

  expect(result).toEqual({ destination: "directory", path: destination });
  expect(await readFile(join(destination, "schema.json"), "utf8")).toBe(artifact);
  expect(Buffer.from(await readFile(join(destination, "field-notes", "field-notes.txt")))).toEqual(
    Buffer.from(textBytes),
  );
  expect(Buffer.from(await readFile(join(destination, "service-sheet", "input.pdf")))).toEqual(
    Buffer.from(pdfBytes),
  );
  expect(JSON.parse(await readFile(join(destination, "manifest.json"), "utf8"))).toEqual({
    name: "Operator named corpus",
    schema: "schema.json",
    provenance: "real",
    prompt: { instructions: "" },
  });
  expect(
    JSON.parse(await readFile(join(destination, "service-sheet", "case.json"), "utf8")),
  ).toEqual({
    id: "service-sheet",
    inputs: [
      {
        file: "input.pdf",
        kind: "document",
        capture: { capturedAt: "2026-02-11T08:15:00Z", pageCount: 7 },
      },
    ],
    expected: {},
  });

  const loaded = loadCorpus(destination);
  expect(loaded.manifest.name).toBe("Operator named corpus");
  expect(loaded.manifest.provenance).toBe("real");
  expect(loaded.manifest.prompt).toEqual({ instructions: "" });
  expect(loaded.cases.map((entry) => entry.id)).toEqual(["field-notes", "service-sheet"]);
  expect(loaded.cases.every((entry) => Object.keys(entry.expected).length === 0)).toBe(true);
  expect(loaded.cases.every((entry) => entry.defaults === undefined)).toBe(true);
  expect(loaded.cases[0]?.inputs).toEqual([
    { kind: "text", file: "field-notes.txt", text: samples[0]?.inputs[0]?.text },
  ]);
  expect(loaded.cases[1]?.inputs[0]).toMatchObject({
    kind: "document",
    file: "input.pdf",
    capture: { capturedAt: "2026-02-11T08:15:00Z", pageCount: 7 },
  });
});

test("an existing file or directory is refused unchanged and leaves no staging directory", async () => {
  const artifact = serializeSchemaInitDocument(document);
  const existingFile = join(directory, "existing-file");
  await writeFile(existingFile, "keep me");
  await expect(
    writeSchemaInitCorpus(existingFile, artifact, samples, {
      name: "refused",
      provenance: "synthetic",
    }),
  ).rejects.toThrow(/already exists/u);
  expect(await readFile(existingFile, "utf8")).toBe("keep me");

  const existingDirectory = join(directory, "existing-directory");
  await defaultOperatorDirectoryFileSystem.mkdir(existingDirectory);
  await writeFile(join(existingDirectory, "keep.txt"), "also keep me");
  await expect(
    writeSchemaInitCorpus(existingDirectory, artifact, samples, {
      name: "refused",
      provenance: "synthetic",
    }),
  ).rejects.toBeInstanceOf(OperatorError);
  expect(await readFile(join(existingDirectory, "keep.txt"), "utf8")).toBe("also keep me");
  await assertNoStaging();
});

test("a non-empty destination created at rename wins the race and the staged scaffold is removed", async () => {
  const artifact = serializeSchemaInitDocument(document);
  const destination = corpusPath();
  const fs: OperatorDirectoryFileSystem = {
    ...defaultOperatorDirectoryFileSystem,
    rename: async (source, target) => {
      await defaultOperatorDirectoryFileSystem.mkdir(target);
      await writeFile(join(target, "raced.txt"), "another writer owns this");
      await rename(source, target);
    },
  };

  await expect(
    writeSchemaInitCorpus(
      destination,
      artifact,
      samples,
      { name: "raced", provenance: "synthetic" },
      { fs },
    ),
  ).rejects.toThrow(/already exists|not empty/u);
  expect(await readFile(join(destination, "raced.txt"), "utf8")).toBe("another writer owns this");
  expect(await readdir(destination)).toEqual(["raced.txt"]);
  await assertNoStaging();
});

test("a write fault midway through the scaffold leaves no destination or staging survivor", async () => {
  const artifact = serializeSchemaInitDocument(document);
  const destination = corpusPath();
  const fs: OperatorDirectoryFileSystem = {
    ...defaultOperatorDirectoryFileSystem,
    writeFile: async (path, contents) => {
      await defaultOperatorDirectoryFileSystem.writeFile(path, contents);
      if (path.endsWith("input.pdf")) throw new Error("injected mid-scaffold write failure");
    },
  };

  await expect(
    writeSchemaInitCorpus(
      destination,
      artifact,
      samples,
      { name: "failed", provenance: "synthetic" },
      { fs },
    ),
  ).rejects.toThrow("injected mid-scaffold write failure");
  await expect(readFile(destination)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readdir(directory)).toEqual([]);
});

test("a collision while staging is not reported as an existing destination", async () => {
  const artifact = serializeSchemaInitDocument(document);
  const destination = corpusPath();
  const fs: OperatorDirectoryFileSystem = {
    ...defaultOperatorDirectoryFileSystem,
    writeFile: async (path, contents) => {
      if (path.endsWith("case.json")) {
        throw Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });
      }
      await defaultOperatorDirectoryFileSystem.writeFile(path, contents);
    },
  };

  const failure = await writeSchemaInitCorpus(
    destination,
    artifact,
    samples,
    { name: "collided", provenance: "synthetic" },
    { fs },
  ).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("could not write the directory artifact");
  expect((failure as Error).message).not.toContain("already exists — refusing to overwrite");
  await expect(readFile(destination)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readdir(directory)).toEqual([]);
});

test("a bare-PDF scaffold round-trips through loadCorpus with measured and stamped capture metadata", async () => {
  const source = path.join(directory, "intake-form.pdf");
  await writeFile(
    source,
    await readFile(
      fileURLToPath(
        new URL("../../ribo-transcriber-pdfjs/src/fixtures/three-page.pdf", import.meta.url),
      ),
    ),
  );
  const loadedSamples = await loadSchemaInitSamples([source], {
    clock: () => new Date("2026-06-01T09:30:00.000Z"),
  });
  const destination = join(directory, "bare-pdf-corpus");

  const result = await writeSchemaInitCorpus(
    destination,
    serializeSchemaInitDocument(document),
    loadedSamples,
    { name: "Bare PDF corpus", provenance: "real" },
  );

  expect(result).toEqual({ destination: "directory", path: destination });
  const corpus = loadCorpus(destination);
  expect(corpus.cases.map((entry) => entry.id)).toEqual(["intake-form"]);
  expect(Buffer.from(await readFile(join(destination, "intake-form", "intake-form.pdf")))).toEqual(
    await readFile(source),
  );
  expect(JSON.parse(await readFile(join(destination, "intake-form", "case.json"), "utf8"))).toEqual(
    {
      id: "intake-form",
      inputs: [
        {
          file: "intake-form.pdf",
          kind: "document",
          capture: { capturedAt: "2026-06-01T09:30:00.000Z", pageCount: 3 },
        },
      ],
      expected: {},
    },
  );
  expect(corpus.cases[0]?.inputs[0]).toMatchObject({
    kind: "document",
    capture: { capturedAt: "2026-06-01T09:30:00.000Z", pageCount: 3 },
  });
});

test("a plain-folder scaffold declares the inferred order and caseTextOf equals the sample text", async () => {
  const folder = join(directory, "plain-job");
  await mkdir(folder);
  // Written in an order that differs from byte-wise file-name order.
  await writeFile(join(folder, "b-notes.md"), "markdown notes\n");
  await writeFile(join(folder, "a-sheet.txt"), "Address: 1 Main Street\n");
  const loadedSamples = await loadSchemaInitSamples([folder], {
    clock: () => new Date("2026-06-01T09:30:00.000Z"),
  });
  const destination = join(directory, "plain-folder-corpus");

  const result = await writeSchemaInitCorpus(
    destination,
    serializeSchemaInitDocument(document),
    loadedSamples,
    { name: "Plain folder corpus", provenance: "real" },
  );

  expect(result).toEqual({ destination: "directory", path: destination });
  // The scaffolded case.json declares the same byte-wise order the loader
  // inferred and stderr printed.
  expect(JSON.parse(await readFile(join(destination, "plain-job", "case.json"), "utf8"))).toEqual({
    id: "plain-job",
    inputs: [
      { file: "a-sheet.txt", kind: "text" },
      { file: "b-notes.md", kind: "text" },
    ],
    expected: {},
  });
  const loaded = loadCorpus(destination);
  const entry = loaded.cases.find((candidate) => candidate.id === "plain-job");
  expect(entry).toBeDefined();
  if (entry === undefined) return;
  // The case's eval text is byte-identical to the sample text the draft read.
  expect(caseTextOf(loaded, entry, new Map())).toBe(loadedSamples[0]?.text);
});

test("a multi-input scaffold round-trips through loadCorpus with caseTextOf equal to the sample text", async () => {
  const transcriptBytes = new TextEncoder().encode("The boiler chain was replaced.\n");
  const noteBytes = new TextEncoder().encode("No additional observations.\n");
  const documentText = "Chain replaced";
  const multiInputs = [
    input("spoken-case", "input.pdf", "document", documentText, pdfBytes, capture),
    input(
      "spoken-case",
      "spoken.txt",
      "transcript",
      new TextDecoder().decode(transcriptBytes),
      transcriptBytes,
    ),
    input("spoken-case", "note.txt", "text", new TextDecoder().decode(noteBytes), noteBytes),
  ];
  const multi: SchemaInitSample = {
    name: "spoken-case",
    inputs: multiInputs,
    text: joinCaseInputTexts(multiInputs),
  };
  const destination = join(directory, "multi-corpus");

  const result = await writeSchemaInitCorpus(
    destination,
    serializeSchemaInitDocument(document),
    [multi],
    {
      name: "Multi corpus",
      provenance: "real",
    },
  );

  expect(result).toEqual({ destination: "directory", path: destination });
  const loaded = loadCorpus(destination);
  const entry = loaded.cases.find((candidate) => candidate.id === "spoken-case");
  expect(entry).toBeDefined();
  // Every input is written in declared order, each document with its own
  // capture block.
  expect(
    entry?.inputs.map((candidate) => ({ file: candidate.file, kind: candidate.kind })),
  ).toEqual([
    { file: "input.pdf", kind: "document" },
    { file: "spoken.txt", kind: "transcript" },
    { file: "note.txt", kind: "text" },
  ]);
  expect(
    Buffer.from(await readFile(join(destination, "spoken-case", "spoken.txt"))).equals(
      transcriptBytes,
    ),
  ).toBe(true);
  if (entry === undefined) return;
  // The case's eval text is byte-identical to the sample text the draft read:
  // the one join implementation, markers on, declared order.
  const documents = new Map(
    multi.inputs
      .filter((candidate) => candidate.kind === "document")
      .map((candidate) => [documentTextKey(multi.name, candidate.file), candidate.text] as const),
  );
  expect(caseTextOf(loaded, entry, documents)).toBe(multi.text);
});

// --- --draft-from: the scaffold still carries every sample, in declared order ---

test("--draft-from limits the prompt but scaffolds every non-alphabetically passed sample with declared input order", async () => {
  const zuluBytes = new TextEncoder().encode("Zulu observed value.\n");
  const zuluInputs = [
    input(
      "zulu",
      "b-second.txt",
      "transcript",
      "The boiler chain was replaced.\n",
      new TextEncoder().encode("The boiler chain was replaced.\n"),
    ),
    input("zulu", "a-first.txt", "text", new TextDecoder().decode(zuluBytes), zuluBytes),
  ];
  const zulu: SchemaInitSample = {
    name: "zulu",
    inputs: zuluInputs,
    text: joinCaseInputTexts(zuluInputs),
  };
  const alpha: SchemaInitSample = {
    name: "alpha",
    inputs: [
      input(
        "alpha",
        "alpha.txt",
        "text",
        "Alpha text for the draft.\n",
        new TextEncoder().encode("Alpha text for the draft.\n"),
      ),
    ],
    text: "Alpha text for the draft.\n",
  };
  const mike: SchemaInitSample = {
    name: "mike",
    inputs: [
      input(
        "mike",
        "mike.txt",
        "text",
        "Mike text for the draft.\n",
        new TextEncoder().encode("Mike text for the draft.\n"),
      ),
    ],
    text: "Mike text for the draft.\n",
  };
  // Deliberately non-alphabetic positional order, with alpha the only drafting sample.
  const samples = [zulu, alpha, mike];
  const reply = toSchemaInitFlatReply({
    root: {
      kind: "object",
      description: "A draft grounded only in alpha.",
      properties: [
        {
          name: "value",
          node: {
            kind: "string",
            description: "An observed value.",
            evidence: { source: "alpha", quote: "Alpha text for the draft." },
          },
        },
      ],
    },
  });
  const chat = { complete: vi.fn(async () => ({ content: reply })) };
  const ignore = new Writable({ write: (_c, _e, cb) => cb() });
  const directory = await mkdtemp(join(tmpdir(), "ribo-schema-init-draft-from-scaffold-"));
  try {
    const corpus = join(directory, "corpus");
    await runSchemaInitCommand(
      ["./zulu", "./alpha", "./mike"],
      {
        backend: "openai-compatible",
        model: "stub-schema-author",
        corpus,
        corpusName: "Subset corpus",
        corpusProvenance: "real",
        draftFrom: ["alpha"],
      },
      {
        cwd: directory,
        env: {},
        stdout: ignore,
        stderr: ignore,
        confirmation: null,
        loadSamples: async (sources) => {
          expect(sources).toEqual(["./zulu", "./alpha", "./mike"]);
          return samples;
        },
        prepareBackend: async () => chat,
      },
    );

    // Only the drafting sample reached the model.
    expect(chat.complete).toHaveBeenCalledTimes(1);
    const calls = chat.complete.mock.calls as unknown as Array<
      [{ messages: ReadonlyArray<{ content: string }> }]
    >;
    const prompt = calls[0]![0].messages.map((message) => message.content).join("\n");
    expect(prompt).toContain("Alpha text for the draft.");
    expect(prompt).not.toContain("Mike text for the draft.");
    expect(prompt).not.toContain("boiler chain");

    // All three samples scaffolded as cases, and the corpus loads. The loaded
    // order is the loader's own case-id sort, not the command line's.
    const loaded = loadCorpus(corpus);
    expect(loaded.cases.map((entry) => entry.id)).toEqual(["alpha", "mike", "zulu"]);
    // The multi-input case keeps exactly its declared input order.
    const zuluCase = loaded.cases.find((entry) => entry.id === "zulu");
    expect(
      zuluCase?.inputs.map((candidate) => ({ file: candidate.file, kind: candidate.kind })),
    ).toEqual([
      { file: "b-second.txt", kind: "transcript" },
      { file: "a-first.txt", kind: "text" },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
