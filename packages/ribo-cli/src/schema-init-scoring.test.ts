/**
 * @file Schema init's scoring declarations: the draft asks for calendar-date
 * and free-text marks, renders the date format, and scaffolds the manifest's
 * `scoring.freeText` with exactly the marked paths.
 *
 * The drafting model is a scripted `ChatClient` and every directory is a
 * temp one — no binary, no network, no credential, no spend.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import type { ChatClient, ChatRequest } from "@azx/ribo-core";
import { afterEach, expect, test, vi } from "vitest";

import { loadCorpus } from "./corpus.js";
import { estimateFixedCallSpend } from "./operator/spend.js";
import type { FixedCallSpendEstimate } from "./operator/spend.js";
import { runSchemaInitCommand } from "./schema-init/command.js";
import { initialSchemaInitPrompt } from "./schema-init/prompt.js";
import { initSchema } from "./index.js";
import type { SchemaInitSample } from "./index.js";
import { toSchemaInitFlatReply } from "./test-support/flat-reply.js";

vi.setConfig({ testTimeout: 30_000 });

const sample: SchemaInitSample = {
  name: "field-notes",
  inputs: [
    {
      path: "/samples/field-notes.txt",
      file: "field-notes.txt",
      kind: "text",
      text: "Visited: June 12, 2026\nWho pays: the homeowner pays the utility company.\n",
      bytes: new TextEncoder().encode(
        "Visited: June 12, 2026\nWho pays: the homeowner pays the utility company.\n",
      ),
    },
  ],
  text: "Visited: June 12, 2026\nWho pays: the homeowner pays the utility company.\n",
};

const proposal = {
  root: {
    kind: "object",
    description: "A drafted visit record.",
    properties: [
      {
        name: "visited",
        node: {
          kind: "string",
          description: "The visit date.",
          evidence: { source: "field-notes", quote: "Visited: June 12, 2026" },
          optional: null,
          enum: null,
          format: "date",
          freeText: null,
        },
      },
      {
        name: "whoPays",
        node: {
          kind: "string",
          description: "Who pays, as a sentence.",
          evidence: { source: "field-notes", quote: "the homeowner pays the utility company" },
          optional: null,
          enum: null,
          format: null,
          freeText: true,
        },
      },
    ],
  },
};

function scriptedChat(content: string): {
  readonly chat: ChatClient;
  readonly requests: ChatRequest[];
} {
  const requests: ChatRequest[] = [];
  return {
    requests,
    chat: {
      async complete(request) {
        requests.push(request);
        return { content };
      },
    },
  };
}

function muteStream(): Writable {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
}

let directory: string;

afterEach(async () => {
  if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  directory = undefined as unknown as string;
});

test("the initial request asks for date formats and free-text marks", async () => {
  const request = initialSchemaInitPrompt([sample], "stub-schema-author");
  const system = request.messages[0]!.content;
  expect(system).toContain('format: "date"');
  expect(system).toContain("freeText: true");
});

test("a draft's date leaf renders as the declared OpenAPI format", async () => {
  const { chat, requests } = scriptedChat(toSchemaInitFlatReply(proposal));
  const draft = await initSchema([sample], { chat, model: "stub-schema-author" });
  expect(requests).toHaveLength(1);
  const properties = draft.document.properties as Record<string, { format?: string }>;
  expect(properties.visited?.format).toBe("date");
  expect(properties.whoPays?.format).toBeUndefined();
});

test("the scaffolded manifest carries exactly the marked free-text paths", async () => {
  directory = await mkdtemp(join(tmpdir(), "ribo-schema-init-scoring-"));
  const { chat, requests } = scriptedChat(toSchemaInitFlatReply(proposal));
  const result = await runSchemaInitCommand(
    ["./field-notes.txt"],
    {
      backend: "openai-compatible",
      model: "stub-schema-author",
      corpus: "corpus",
      corpusName: "Scoring corpus",
      corpusProvenance: "real",
    },
    {
      cwd: directory,
      env: {},
      stdout: muteStream(),
      stderr: muteStream(),
      confirmation: null,
      loadSamples: async () => [sample],
      prepareBackend: async () => chat,
      estimateSpend: (input): FixedCallSpendEstimate => estimateFixedCallSpend(input),
    },
  );
  expect(requests).toHaveLength(1);
  const manifest = JSON.parse(
    await readFile(join(result.corpusOutput!.path, "manifest.json"), "utf8"),
  ) as { scoring?: { freeText?: readonly string[] } };
  expect(manifest.scoring).toEqual({ freeText: ["whoPays"] });
  // The published corpus loads, and the loader accepts the declaration.
  const corpus = loadCorpus(result.corpusOutput!.path);
  expect(corpus.manifest.scoring?.freeText).toEqual(["whoPays"]);
});
