/**
 * @file The installed schema-init command, driven through its built bin with
 * local HTTP and shadowing CLI stubs only.
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { loadCorpus } from "./corpus.js";
import { defaultOperatorDirectoryFileSystem } from "./operator/output.js";
import { DEFAULT_COMPLETION_TOKENS } from "./operator/spend.js";
import { runSchemaInitCommand } from "./schema-init/command.js";
import { buildCliOnce } from "./test-support/build-once.js";
import { toSchemaInitFlatObject } from "./test-support/flat-reply.js";

vi.setConfig({ testTimeout: 30_000 });

const proposal = toSchemaInitFlatObject({
  root: {
    kind: "object",
    description: "A drafted home audit.",
    properties: [
      {
        name: "address",
        node: {
          kind: "string",
          description: "The street address.",
          evidence: { source: "field-notes", quote: "Address: 1 Main Street" },
          // The strict wire form lists every member; an absent optional one arrives as null.
          optional: null,
          format: null,
          freeText: null,
          enum: null,
        },
      },
    ],
  },
});

interface WireBody {
  readonly model: string;
  readonly max_tokens?: number;
  readonly messages: readonly { readonly content: string }[];
}

let server: Server;
let baseUrl: string;
let received: WireBody[] = [];
/** The Authorization header each stubbed request carried, aligned with `received`. */
let receivedAuthorization: (string | undefined)[] = [];
let directory: string;
let direct: string;
let stubDirectory: string;
let stubLog: string;
let bin: string;
/**
 * The draft reply the HTTP stub serves — swappable per test, so a suite can
 * draft a schema with (or without) collection groups.
 */
let servedProposal: unknown = proposal;

beforeAll(async () => {
  bin = buildCliOnce();
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as WireBody;
      received.push(body);
      receivedAuthorization.push(request.headers.authorization);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  body.model === "invalid-model" ? "not JSON" : JSON.stringify(servedProposal),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("stub server has no port");
  baseUrl = `http://127.0.0.1:${address.port}/v1`;

  stubDirectory = mkdtempSync(join(tmpdir(), "ribo-schema-init-bin-stubs-"));
  stubLog = join(stubDirectory, "calls.log");
  const source = `#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify(args) + "\\n");
if (args.includes("--version")) {
  process.stdout.write("stub schema author\\n");
  process.exit(Number(process.env.STUB_VERSION_EXIT || "0"));
}
if (process.env.STUB_ALTERNATE) {
  const counterFile = process.env.STUB_ALTERNATE;
  const draws = Number(fs.readFileSync(counterFile, "utf8") || "0") + 1;
  fs.writeFileSync(counterFile, String(draws));
  if (draws % 2 === 1) {
    fs.readFileSync(0, "utf8");
    process.stderr.write("transient stub exit\\n");
    process.exit(1);
  }
}
if (process.env.STUB_PROMPTS) {
  fs.appendFileSync(process.env.STUB_PROMPTS, fs.readFileSync(0, "utf8") + "\\n===\\n");
}
// A claude native call (--json-schema) reads a JSON envelope: the reply object
// rides structured_output. Everything else reads the bare reply object.
function writeReply(replyText) {
  let reply;
  try {
    reply = JSON.parse(replyText);
  } catch {
    process.stdout.write(replyText); // unparseable on purpose: the transport rejects it
    process.exit(0);
  }
  if (args.includes("--json-schema")) {
    process.stdout.write(JSON.stringify({ type: "result", subtype: "success", structured_output: reply }));
  } else {
    process.stdout.write(replyText);
  }
  process.exit(0);
}
if (process.env.STUB_REPLIES) {
  const replies = JSON.parse(fs.readFileSync(process.env.STUB_REPLIES, "utf8"));
  const reply = replies.shift();
  fs.writeFileSync(process.env.STUB_REPLIES, JSON.stringify(replies));
  fs.readFileSync(0, "utf8");
  writeReply(JSON.stringify(reply));
}
if (process.env.STUB_RAW) {
  fs.readFileSync(0, "utf8");
  writeReply(fs.readFileSync(process.env.STUB_RAW, "utf8"));
}
fs.readFileSync(0, "utf8");
writeReply(${JSON.stringify(JSON.stringify(proposal))});
`;
  for (const binary of ["claude", "codex"]) {
    const path = join(stubDirectory, binary);
    writeFileSync(path, source);
    chmodSync(path, 0o755);
  }
}, 120_000);

afterAll(async () => {
  rmSync(stubDirectory, { recursive: true, force: true });
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ribo-schema-init-command-"));
  direct = join(directory, "field-notes.txt");
  writeFileSync(direct, "Address: 1 Main Street\nYear built: 1984\n");
  received = [];
  receivedAuthorization = [];
  rmSync(stubLog, { force: true });
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function runBin(
  args: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv } = {},
): Promise<Run> {
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: directory,
    env: options.env ?? {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: "stub-only",
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (stdout += chunk));
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { status, stdout, stderr };
}

const runInit = (args: readonly string[], options?: Parameters<typeof runBin>[1]): Promise<Run> =>
  runBin(["schema", "init", ...args], options);

const requiredFlags = ["--backend", "openai-compatible", "--model", "gpt-4o"] as const;

function transcriptCase(id = "spoken-note"): string {
  const caseDirectory = join(directory, id);
  mkdirSync(caseDirectory);
  writeFileSync(join(caseDirectory, "input.txt"), "The boiler chain was replaced.\n");
  writeFileSync(
    join(caseDirectory, "case.json"),
    JSON.stringify({
      id,
      inputs: [{ file: "input.txt", kind: "transcript" }],
      expected: { "old.input": { status: "asserted", value: "not copied" } },
      defaults: [{ scope: "old", status: "unmentioned" }],
    }),
  );
  return caseDirectory;
}

function documentCase(): string {
  const caseDirectory = join(directory, "broken-document");
  mkdirSync(caseDirectory);
  writeFileSync(join(caseDirectory, "input.pdf"), "not a PDF");
  writeFileSync(
    join(caseDirectory, "case.json"),
    JSON.stringify({
      id: "broken-document",
      inputs: [
        {
          file: "input.pdf",
          kind: "document",
          capture: { capturedAt: "2026-02-11T08:15:00Z", pageCount: 1 },
        },
      ],
      expected: {},
    }),
  );
  return caseDirectory;
}

function multiInputCase(): string {
  const caseDirectory = join(directory, "spoken-case");
  mkdirSync(caseDirectory);
  writeFileSync(join(caseDirectory, "input.txt"), "The boiler chain was replaced.\n");
  writeFileSync(join(caseDirectory, "note.txt"), "No additional observations.\n");
  writeFileSync(
    join(caseDirectory, "case.json"),
    JSON.stringify({
      id: "spoken-case",
      inputs: [
        { file: "input.txt", kind: "transcript" },
        { file: "note.txt", kind: "text" },
      ],
      expected: {},
    }),
  );
  return caseDirectory;
}

const corpusFlags = [
  "--corpus-name",
  "Operator named corpus",
  "--corpus-provenance",
  "synthetic",
] as const;

const THREE_PAGE_PDF = fileURLToPath(
  new URL("../../ribo-transcriber-pdfjs/src/fixtures/three-page.pdf", import.meta.url),
);

test("stdout carries only the drafted schema and the HTTP response cap reaches the request", async () => {
  const result = await runInit([
    direct,
    ...requiredFlags,
    "--response-cap",
    "64",
    "--max-spend",
    "1000",
  ]);

  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    type: "object",
    properties: { address: { type: "string" } },
  });
  expect(result.stdout).not.toContain("spend estimate");
  expect(result.stderr).toContain("spend estimate");
  expect(result.stderr).toContain("schema inspect");
  expect(result.stderr).toContain("schema plan");
  expect(result.stderr).toContain("corpus text");
  expect(result.stderr).toContain("expectation");
  expect(result.stderr).toContain("eval");
  expect(received).toHaveLength(1);
  expect(received[0]?.max_tokens).toBe(64);
  // A clean HTTP draft says so in the same one-line style.
  expect(result.stderr).toContain("the draft conformed on the first attempt");
  expect(received[0]?.messages.map((message) => message.content).join("\n")).toContain(
    "Year built: 1984",
  );
});

test("--out creates a new schema file and keeps stdout empty", async () => {
  const out = join(directory, "draft.json");
  const result = await runInit([direct, ...requiredFlags, "--out", out]);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ type: "object" });
  expect(received).toHaveLength(1);
  // With no --response-cap, the request still carries the reply cap the estimate priced.
  expect(received[0]?.max_tokens).toBe(DEFAULT_COMPLETION_TOKENS);
});

test("a destination whose parent directory is missing is refused before any request", async () => {
  const missingOut = await runInit([
    direct,
    ...requiredFlags,
    "--out",
    join(directory, "missing", "draft.json"),
  ]);
  expect(missingOut.status).toBe(2);
  expect(missingOut.stderr).toContain("parent directory");
  const missingCorpus = await runInit([
    direct,
    ...requiredFlags,
    "--corpus",
    join(directory, "missing", "corpus"),
    ...corpusFlags,
  ]);
  expect(missingCorpus.status).toBe(2);
  expect(missingCorpus.stderr).toContain("parent directory");
  expect(received).toHaveLength(0);
  expect(existsSync(join(directory, "missing"))).toBe(false);
});

test("samples whose case folders differ only by letter case are refused before any request", async () => {
  const upper = transcriptCase("Field-Notes");
  const corpus = join(directory, "case-corpus");
  const result = await runInit([
    direct,
    upper,
    ...requiredFlags,
    "--corpus",
    corpus,
    ...corpusFlags,
  ]);
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("differ only by letter case");
  expect(received).toHaveLength(0);
  expect(existsSync(corpus)).toBe(false);
});

test("a multi-input case folder with --corpus exits 0 and publishes a loadable corpus", async () => {
  const multi = multiInputCase();
  const out = join(directory, "multi-draft.json");
  const corpus = join(directory, "multi-corpus");
  const result = await runInit([
    direct,
    multi,
    ...requiredFlags,
    "--out",
    out,
    "--corpus",
    corpus,
    ...corpusFlags,
  ]);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  // The scaffolded case keeps both declared inputs, in declared order.
  const loaded = loadCorpus(corpus);
  const entry = loaded.cases.find((candidate) => candidate.id === "spoken-case");
  expect(
    entry?.inputs.map((candidate) => ({ file: candidate.file, kind: candidate.kind })),
  ).toEqual([
    { file: "input.txt", kind: "transcript" },
    { file: "note.txt", kind: "text" },
  ]);
  // The prompt saw both inputs' text, in order.
  const prompt = received[0]?.messages.map((message) => message.content).join("\n") ?? "";
  expect(prompt.indexOf("The boiler chain was replaced.")).toBeGreaterThan(-1);
  expect(prompt.indexOf("No additional observations.")).toBeGreaterThan(
    prompt.indexOf("The boiler chain was replaced."),
  );
});

test("a schema file that fails to publish after the corpus removes the corpus too", async () => {
  const out = join(directory, "late.json");
  const corpus = join(directory, "late-corpus");
  const chat = {
    complete: vi.fn(async () => ({ content: JSON.stringify(proposal) })),
  };
  const ignore = { write: () => true } as unknown as NodeJS.WritableStream;
  const pending = runSchemaInitCommand(
    [direct],
    {
      backend: "openai-compatible",
      model: "gpt-4o",
      out,
      corpus,
      corpusName: "Late corpus",
      corpusProvenance: "synthetic",
      yes: true,
    },
    {
      cwd: directory,
      env: {},
      stdout: ignore,
      stderr: ignore,
      confirmation: null,
      prepareBackend: async () => chat,
      outputFs: {
        lstat: async (path) => (await import("node:fs/promises")).lstat(path),
        writeFile: async (path, artifact) =>
          (await import("node:fs/promises")).writeFile(path, artifact, { flag: "wx" }),
        link: () => Promise.reject(Object.assign(new Error("link refused"), { code: "EACCES" })),
        unlink: async (path) => (await import("node:fs/promises")).unlink(path),
      },
      directoryFs: defaultOperatorDirectoryFileSystem,
    },
  );
  await expect(pending).rejects.toThrow("was removed so no partial scaffold remains");
  expect(chat.complete).toHaveBeenCalledTimes(1);
  expect(existsSync(corpus)).toBe(false);
  expect(existsSync(out)).toBe(false);
  expect(readdirSync(directory).filter((name) => name.includes(".ribo-"))).toEqual([]);
});

test("a corpus scaffold has byte-identical schema output, one empty case per sample and all handoffs", async () => {
  const spoken = transcriptCase();
  const out = join(directory, "draft.json");
  const corpus = join(directory, "corpus");
  const result = await runInit([
    direct,
    spoken,
    ...requiredFlags,
    "--out",
    out,
    "--corpus",
    corpus,
    ...corpusFlags,
  ]);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  expect(readFileSync(join(corpus, "schema.json"))).toEqual(readFileSync(out));
  const loaded = loadCorpus(corpus);
  expect(loaded.manifest).toMatchObject({
    name: "Operator named corpus",
    provenance: "synthetic",
    prompt: { instructions: "" },
  });
  expect(loaded.cases.map((entry) => entry.id)).toEqual(["field-notes", "spoken-note"]);
  expect(loaded.cases.every((entry) => Object.keys(entry.expected).length === 0)).toBe(true);
  expect(loaded.cases.every((entry) => entry.defaults === undefined)).toBe(true);
  expect(loaded.cases[0]?.inputs[0]).toMatchObject({ kind: "text", file: "field-notes.txt" });
  expect(loaded.cases[1]?.inputs[0]).toMatchObject({ kind: "transcript", file: "input.txt" });
  for (const handoff of ["schema inspect", "schema plan", "corpus text", "eval"]) {
    expect(result.stderr).toContain(handoff);
  }
  // The expected-answers handoff names propose then review, on one line that
  // says nothing about prompt instructions (ADR 0049).
  const expectedAnswers = result.stderr
    .split("\n")
    .find((line) => line.includes("expected-answers handoff"));
  expect(expectedAnswers).toBeDefined();
  expect(expectedAnswers).toContain(`ribo corpus propose ${corpus}`);
  expect(expectedAnswers).toContain("--backend <name> --model <id>");
  expect(expectedAnswers).toMatch(/prefer a proposer that is not the model you will score/u);
  expect(expectedAnswers).toContain(`ribo corpus review ${corpus}`);
  expect(expectedAnswers).not.toContain("instruction");
  // The old hand-authoring wording for expected answers is gone.
  expect(result.stderr).not.toContain("author them explicitly before measuring");
  // Prompt instructions stay the author's, on their own line, and the
  // expected-answers handoff does not replace that line.
  const instructions = result.stderr
    .split("\n")
    .find((line) => line.includes("prompt-instructions handoff"));
  expect(instructions).toBeDefined();
  expect(instructions).toContain("empty");
  expect(instructions).toMatch(/author/u);
  expect(instructions).not.toContain("propose");
  // Eval runs only after review.
  const evalLine = result.stderr.split("\n").find((line) => line.includes("eval handoff"));
  expect(evalLine).toBeDefined();
  expect(evalLine).toMatch(/review/iu);
});

test("the eval handoff recommends per-row exactly when the draft has collection groups", async () => {
  // A draft with a collection: the handoff names per-row, the strategy that
  // inventories every list's rows first.
  const collectionDraft = toSchemaInitFlatObject({
    root: {
      kind: "object",
      description: "A drafted home audit.",
      properties: [
        {
          name: "systems",
          node: {
            kind: "collection",
            description: "The mechanical systems.",
            items: {
              kind: "object",
              description: "One system.",
              properties: [
                {
                  name: "name",
                  node: {
                    kind: "string",
                    description: "The system's name.",
                    evidence: { source: "field-notes", quote: "1 Main Street" },
                    optional: null,
                    format: null,
                    freeText: null,
                    enum: null,
                  },
                },
              ],
            },
          },
        },
      ],
    },
  });
  servedProposal = collectionDraft;
  try {
    const withCollection = await runInit([
      direct,
      ...requiredFlags,
      "--out",
      join(directory, "draft.json"),
    ]);
    expect(withCollection.status).toBe(0);
    const perRowLine = withCollection.stderr
      .split("\n")
      .find((line) => line.includes("eval handoff"));
    expect(perRowLine).toContain("--strategy per-row");
    expect(perRowLine).not.toContain("--strategy single-shot");

    // And a draft with no collection still names single-shot.
    servedProposal = proposal;
    const flat = await runInit([direct, ...requiredFlags, "--out", join(directory, "flat.json")]);
    expect(flat.status).toBe(0);
    const singleShotLine = flat.stderr.split("\n").find((line) => line.includes("eval handoff"));
    expect(singleShotLine).toContain("--strategy single-shot");
    expect(singleShotLine).not.toContain("--strategy per-row");
  } finally {
    servedProposal = proposal;
  }
});

test("existing --out and --corpus destinations are refused before any request and never overwritten", async () => {
  const out = join(directory, "existing.json");
  writeFileSync(out, "original schema bytes");
  const existingOut = await runInit([direct, ...requiredFlags, "--out", out]);
  expect(existingOut.status).toBe(2);
  expect(existingOut.stdout).toBe("");
  expect(existingOut.stderr).toContain("already exists");
  expect(readFileSync(out, "utf8")).toBe("original schema bytes");
  expect(received).toHaveLength(0);

  const corpus = join(directory, "existing-corpus");
  mkdirSync(corpus);
  writeFileSync(join(corpus, "keep.txt"), "original corpus bytes");
  const existingCorpus = await runInit([
    direct,
    ...requiredFlags,
    "--corpus",
    corpus,
    ...corpusFlags,
  ]);
  expect(existingCorpus.status).toBe(2);
  expect(existingCorpus.stdout).toBe("");
  expect(existingCorpus.stderr).toContain("already exists");
  expect(readFileSync(join(corpus, "keep.txt"), "utf8")).toBe("original corpus bytes");
  expect(received).toHaveLength(0);
  expect(readdirSync(directory).filter((name) => name.includes(".ribo-"))).toEqual([]);
});

test("usage and invalid corpus metadata combinations exit 2 without a destination or request", async () => {
  const out = join(directory, "usage.json");
  const cases = [
    [...requiredFlags],
    [direct, "--backend", "openai-compatible"],
    [direct, "--backend", "unknown", "--model", "gpt-4o"],
    [direct, ...requiredFlags, "--response-cap", "0"],
    [direct, ...requiredFlags, "--timeout", "1.5"],
    [direct, ...requiredFlags, "--max-spend", "-1"],
    [direct, ...requiredFlags, "--corpus", "unused"],
    [direct, ...requiredFlags, "--corpus-name", "unused"],
    [direct, "--backend", "claude-cli", "--model", "stub", "--response-cap", "10"],
    [direct, ...requiredFlags, "--timeout", "1"],
  ];

  for (const args of cases) {
    const result = await runInit([...args, "--out", out]);
    expect(result.status, args.join(" ")).toBe(2);
    expect(result.stdout, args.join(" ")).toBe("");
    expect(existsSync(out), args.join(" ")).toBe(false);
  }
  expect(received).toHaveLength(0);
  expect(existsSync(stubLog)).toBe(false);
});

test("a duplicate declared input file in a case folder refuses before any request", async () => {
  const multi = transcriptCase("duplicate-input");
  const caseFile = JSON.parse(readFileSync(join(multi, "case.json"), "utf8")) as {
    inputs: unknown[];
  };
  caseFile.inputs.push({ file: "input.txt", kind: "transcript" });
  writeFileSync(join(multi, "case.json"), JSON.stringify(caseFile));
  const out = join(directory, "multi.json");

  const result = await runInit([direct, multi, ...requiredFlags, "--out", out]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("twice");
  expect(existsSync(out)).toBe(false);
  expect(received).toHaveLength(0);
});

test("a missing HTTP credential exits 2 before any request and leaves no destination", async () => {
  const out = join(directory, "credential.json");
  // The base URL must be non-loopback: a loopback endpoint needs no key.
  const result = await runInit([direct, ...requiredFlags, "--out", out], {
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      OPENAI_BASE_URL: "https://api.openai.com/v1",
    },
  });

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("OPENAI_API_KEY");
  expect(received).toHaveLength(0);
  expect(existsSync(out)).toBe(false);
});

test("a loopback endpoint drafts keyless: no Authorization header, no .env.local key", async () => {
  const out = join(directory, "keyless.json");
  // A fresh working directory with no `.env.local`, and no OPENAI_API_KEY in
  // the environment — the loopback base URL is the only configuration.
  const result = await runInit([direct, ...requiredFlags, "--out", out, "--max-spend", "1000"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      OPENAI_BASE_URL: baseUrl,
    },
  });

  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ type: "object" });
  expect(received).toHaveLength(1);
  expect(receivedAuthorization[0]).toBeUndefined();
  // The local statement rides the estimate, since the endpoint is loopback.
  expect(result.stderr).toContain("local (loopback) endpoint");
});

test("a loopback endpoint with a key still sends the bearer header", async () => {
  const out = join(directory, "keyed.json");
  const result = await runInit([direct, ...requiredFlags, "--out", out, "--max-spend", "1000"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: "loopback-key",
    },
  });

  expect(result.status).toBe(0);
  expect(receivedAuthorization[0]).toBe("Bearer loopback-key");
});

test("a shadowing CLI executable drafts without a credential and honors its timeout flag", async () => {
  const result = await runInit(
    [direct, "--backend", "claude-cli", "--model", "claude-haiku-5-5", "--timeout", "2"],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
      },
    },
  );

  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ type: "object" });
  const calls = readFileSync(stubLog, "utf8").trim().split("\n");
  expect(calls).toHaveLength(2);
  expect(JSON.parse(calls[0]!)).toEqual(["--version"]);
  expect(JSON.parse(calls[1]!)).toContain("claude-haiku-5-5");
  expect(result.stderr).toContain("the draft conformed on the first attempt");
});

test("a missing-root CLI reply is repaired on a retry with the problems named", async () => {
  const replies = join(directory, "replies.json");
  writeFileSync(replies, JSON.stringify([{}, proposal]));
  const prompts = join(directory, "prompts.txt");
  const out = join(directory, "repaired.json");
  const result = await runInit(
    [
      direct,
      "--backend",
      "claude-cli",
      "--model",
      "claude-haiku-5-5",
      "--max-retries",
      "1",
      "--out",
      out,
    ],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
        STUB_PROMPTS: prompts,
        STUB_REPLIES: replies,
      },
    },
  );

  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ type: "object" });
  // One preflight --version, the missing-root attempt, the repaired attempt.
  const calls = readFileSync(stubLog, "utf8").trim().split("\n");
  expect(calls).toHaveLength(3);
  // The retry is a repair request: it names the reply's validation problem.
  const promptsSent = readFileSync(prompts, "utf8").split("\n===\n");
  expect(promptsSent).toHaveLength(3);
  expect(promptsSent[0]).not.toContain("Validation problem");
  expect(promptsSent[1]).toContain("Validation problem");
  expect(promptsSent[1]).toContain("required property");
});

test("--max-retries 0 fails a non-conforming CLI reply after one attempt, naming the problem and the draft-from fix, with no outputs", async () => {
  const second = join(directory, "second-notes.txt");
  writeFileSync(second, "Second visit: the chain was replaced again.\n");
  const corpus = join(directory, "zero-retry-corpus");
  const out = join(directory, "zero-retry.json");
  const replies = join(directory, "replies.json");
  writeFileSync(replies, JSON.stringify([{}]));
  const result = await runInit(
    [
      direct,
      second,
      "--backend",
      "claude-cli",
      "--model",
      "claude-haiku-5-5",
      "--corpus",
      corpus,
      ...corpusFlags,
      "--draft-from",
      "field-notes",
      "--draft-from",
      "second-notes",
      "--max-retries",
      "0",
      "--out",
      out,
    ],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
        STUB_REPLIES: replies,
      },
    },
  );

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("after 1 attempt(s)");
  expect(result.stderr).toContain("required property");
  expect(result.stderr).toContain("--draft-from");
  expect(existsSync(out)).toBe(false);
  expect(existsSync(corpus)).toBe(false);
  // One preflight --version and the single refused attempt: nothing retried.
  const calls = readFileSync(stubLog, "utf8").trim().split("\n");
  expect(calls).toHaveLength(2);
});

test("a default malformed reply succeeds within the shared budget", async () => {
  const replies = join(directory, "replies.json");
  writeFileSync(replies, JSON.stringify([{}, proposal]));
  const out = join(directory, "shared.json");
  const result = await runInit(
    [direct, "--backend", "claude-cli", "--model", "claude-haiku-5-5", "--out", out],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
        STUB_REPLIES: replies,
      },
    },
  );

  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ type: "object" });
  // One preflight --version, the malformed attempt, the repaired attempt: the
  // two draws fit the default shared budget and the estimate prices one shape
  // layer over it, not a shape layer times the transport retries.
  const calls = readFileSync(stubLog, "utf8").trim().split("\n");
  expect(calls).toHaveLength(3);
  expect(result.stderr).toContain("CLI shape attempts ×1");
  // The success line names the attempts made and the one rejected reply; the
  // reply itself is still saved only on failure.
  expect(result.stderr).toContain("the draft conformed after 2 attempt(s) with 1 rejected reply");
  expect(result.stderr).not.toContain("rejected-");
});

test("alternating transport and shape failures exhaust the shared default budget", async () => {
  const counter = join(directory, "draws");
  writeFileSync(counter, "0");
  const replies = join(directory, "replies.json");
  writeFileSync(replies, JSON.stringify([{}]));
  const out = join(directory, "alternating.json");
  const result = await runInit(
    [direct, "--backend", "claude-cli", "--model", "claude-haiku-5-5", "--out", out],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
        STUB_ALTERNATE: counter,
        STUB_REPLIES: replies,
      },
    },
  );

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  // The transport failures and the malformed reply drew on the one default
  // budget: the exhaustion message counts every attempt that was made.
  expect(result.stderr).toContain("after 3 attempt(s)");
  expect(result.stderr).toContain("transient stub exit");
  expect(existsSync(out)).toBe(false);
  // One preflight --version and the three budgeted attempts, nothing more.
  const calls = readFileSync(stubLog, "utf8").trim().split("\n");
  expect(calls).toHaveLength(4);
});

test("a failing CLI preflight exits 2 without an artifact", async () => {
  const out = join(directory, "preflight.json");
  const result = await runInit(
    [direct, "--backend", "claude-cli", "--model", "stub", "--out", out, "--max-spend", "1000"],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
        STUB_VERSION_EXIT: "1",
      },
    },
  );

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("--version");
  expect(existsSync(out)).toBe(false);
  expect(received).toHaveLength(0);
});

test("a transcription failure exits 2 before any model request and leaves no destination", async () => {
  const out = join(directory, "transcription.json");
  const result = await runInit([direct, documentCase(), ...requiredFlags, "--out", out]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/transcrib|PDF/iu);
  expect(existsSync(out)).toBe(false);
  expect(received).toHaveLength(0);
});

test("spend refusal and exhausted invalid model output leave neither schema nor corpus destinations", async () => {
  const spendOut = join(directory, "spend.json");
  const spendCorpus = join(directory, "spend-corpus");
  const refused = await runInit([
    direct,
    ...requiredFlags,
    "--max-spend",
    "0.000001",
    "--out",
    spendOut,
    "--corpus",
    spendCorpus,
    ...corpusFlags,
  ]);
  expect(refused.status).toBe(2);
  expect(refused.stdout).toBe("");
  expect(refused.stderr).toContain("above the ceiling");
  expect(existsSync(spendOut)).toBe(false);
  expect(existsSync(spendCorpus)).toBe(false);
  expect(received).toHaveLength(0);

  const invalidOut = join(directory, "invalid.json");
  const invalidCorpus = join(directory, "invalid-corpus");
  const invalid = await runInit([
    direct,
    "--backend",
    "openai-compatible",
    "--model",
    "invalid-model",
    "--out",
    invalidOut,
    "--corpus",
    invalidCorpus,
    ...corpusFlags,
  ]);
  expect(invalid.status).toBe(2);
  expect(invalid.stdout).toBe("");
  expect(invalid.stderr).toContain("exhausted its named repairs");
  expect(received).toHaveLength(3);
  expect(existsSync(invalidOut)).toBe(false);
  expect(existsSync(invalidCorpus)).toBe(false);
});

test("two plain folders with --corpus produce a two-case loadable corpus and print each inferred order", async () => {
  // The first folder is named after the stub draft's evidence source, so the
  // drafted schema stays evidence-linked over exactly the two folders.
  const plainOne = join(directory, "field-notes");
  mkdirSync(plainOne);
  // Written in an order that differs from byte-wise file-name order.
  writeFileSync(join(plainOne, "zulu.md"), "markdown notes\n");
  writeFileSync(join(plainOne, "alpha.txt"), "Address: 1 Main Street\n");
  const plainTwo = join(directory, "job-two");
  mkdirSync(plainTwo);
  writeFileSync(join(plainTwo, "scan.pdf"), readFileSync(THREE_PAGE_PDF));
  writeFileSync(join(plainTwo, "note.txt"), "No additional observations.\n");
  const out = join(directory, "plain.json");
  const corpus = join(directory, "plain-corpus");
  const result = await runInit([
    plainOne,
    plainTwo,
    ...requiredFlags,
    "--out",
    out,
    "--corpus",
    corpus,
    ...corpusFlags,
  ]);

  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ type: "object" });
  // One stderr line per plain folder, naming the sample, the order and where
  // to change it.
  const orderLines = result.stderr.split("\n").filter((line) => line.includes("byte-wise"));
  expect(orderLines).toHaveLength(2);
  const oneLine = orderLines.find((line) => line.includes('"field-notes"'));
  const twoLine = orderLines.find((line) => line.includes("job-two"));
  expect(oneLine).toBeDefined();
  expect(twoLine).toBeDefined();
  expect(oneLine).toContain("alpha.txt, zulu.md");
  expect(twoLine).toContain("note.txt, scan.pdf");
  expect(oneLine).toContain("case.json");
  expect(oneLine).toContain('"inputs"');
  // The scaffold keeps each folder's inferred order, and the corpus loads.
  const loaded = loadCorpus(corpus);
  expect(loaded.cases.map((entry) => entry.id)).toEqual(["field-notes", "job-two"]);
  expect(loaded.cases[0]?.inputs.map((input) => ({ file: input.file, kind: input.kind }))).toEqual([
    { file: "alpha.txt", kind: "text" },
    { file: "zulu.md", kind: "text" },
  ]);
  expect(loaded.cases[1]?.inputs.map((input) => ({ file: input.file, kind: input.kind }))).toEqual([
    { file: "note.txt", kind: "text" },
    { file: "scan.pdf", kind: "document" },
  ]);
});

test("help names the inputs, output and spend flags and only exit codes 0 and 2", async () => {
  const result = await runInit(["--help"]);

  expect(result.status).toBe(0);
  expect(result.stdout).toContain("<samples...>");
  expect(result.stdout).toContain("--out <file>");
  expect(result.stdout).toContain("--corpus <dir>");
  expect(result.stdout).toContain("--corpus-name <name>");
  expect(result.stdout).toContain("--corpus-provenance <kind>");
  expect(result.stdout).toContain("--response-cap <n>");
  expect(result.stdout).toContain("--timeout <seconds>");
  expect(result.stdout).toContain("--max-spend <usd>");
  expect(result.stdout).toContain("--captured-at <iso>");
  expect(result.stdout).toContain("intake-form.pdf");
  // The three sample forms: direct files, plain folders and case folders.
  expect(result.stdout).toContain("plain folder");
  expect(result.stdout).toContain("bare PDF");
  expect(result.stdout).toContain("case folder");
  expect(result.stdout).toMatch(/0\s+the schema was drafted/u);
  expect(result.stdout).toMatch(/2\s+the command could not run/u);
  expect(result.stdout).not.toMatch(/^\s*1\s+/mu);
});

test("an invalid --captured-at exits 2 with ISO guidance before the stub backend is called", async () => {
  const out = join(directory, "captured-at.json");
  const result = await runInit([
    direct,
    ...requiredFlags,
    "--captured-at",
    "not-a-datetime",
    "--out",
    out,
  ]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("ISO 8601");
  expect(existsSync(out)).toBe(false);
  expect(received).toHaveLength(0);
  expect(existsSync(stubLog)).toBe(false);
});

test("--captured-at with only text samples exits 2 before the stub backend is called", async () => {
  const out = join(directory, "text-only.json");
  const result = await runInit([
    direct,
    ...requiredFlags,
    "--captured-at",
    "2026-06-01T09:00:00Z",
    "--out",
    out,
  ]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("--captured-at");
  expect(existsSync(out)).toBe(false);
  expect(received).toHaveLength(0);
  expect(existsSync(stubLog)).toBe(false);
});

test("a bare PDF with --corpus drafts, scaffolds the measured and stamped capture, and prints one stamp line", async () => {
  const barePdf = join(directory, "intake-form.pdf");
  writeFileSync(
    barePdf,
    readFileSync(
      fileURLToPath(
        new URL("../../ribo-transcriber-pdfjs/src/fixtures/three-page.pdf", import.meta.url),
      ),
    ),
  );
  const out = join(directory, "bare-pdf.json");
  const corpus = join(directory, "bare-pdf-corpus");
  const result = await runInit([
    barePdf,
    direct,
    ...requiredFlags,
    "--out",
    out,
    "--corpus",
    corpus,
    ...corpusFlags,
  ]);

  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ type: "object" });
  // One stderr line names the stamped file, the instant and the flag.
  const stampLine = result.stderr.split("\n").filter((line) => line.includes("capturedAt"));
  expect(stampLine).toHaveLength(1);
  expect(stampLine[0]).toContain("intake-form.pdf");
  expect(stampLine[0]).toMatch(/capturedAt \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u);
  expect(stampLine[0]).toContain("--captured-at");
  // The scaffold carries the measured page count and the stamped instant.
  const caseFile = JSON.parse(await readFile(join(corpus, "intake-form", "case.json"), "utf8")) as {
    inputs: { capture: { capturedAt: string; pageCount: number } }[];
  };
  expect(caseFile.inputs[0]?.capture).toMatchObject({ pageCount: 3 });
  expect(caseFile.inputs[0]?.capture.capturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
});

// --- --draft-from: refusals land before any model call ---

test("an unknown --draft-from name exits 2 before the stub is called", async () => {
  const out = join(directory, "unknown-draft-from.json");
  const corpus = join(directory, "unknown-draft-from-corpus");
  const result = await runInit([
    direct,
    ...requiredFlags,
    "--corpus",
    corpus,
    ...corpusFlags,
    "--draft-from",
    "no-such-sample",
    "--out",
    out,
  ]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("matches no passed sample");
  expect(result.stderr).toContain('"field-notes"');
  expect(existsSync(out)).toBe(false);
  expect(existsSync(corpus)).toBe(false);
  expect(received).toHaveLength(0);
});

test("--draft-from without --corpus exits 2 before the stub is called", async () => {
  const out = join(directory, "draft-from-no-corpus.json");
  const result = await runInit([
    direct,
    ...requiredFlags,
    "--draft-from",
    "field-notes",
    "--out",
    out,
  ]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("--draft-from requires --corpus");
  expect(existsSync(out)).toBe(false);
  expect(received).toHaveLength(0);
  expect(existsSync(stubLog)).toBe(false);
});

test("an unreadable non-drafting PDF exits 2 before the stub is called", async () => {
  // The non-drafting sample still loads and transcribes before the estimate,
  // so its unreadable PDF refuses the whole run despite --draft-from.
  const brokenPdf = join(directory, "broken.pdf");
  writeFileSync(brokenPdf, "definitely not a pdf");
  const out = join(directory, "unreadable.json");
  const corpus = join(directory, "unreadable-corpus");
  const result = await runInit([
    direct,
    brokenPdf,
    ...requiredFlags,
    "--corpus",
    corpus,
    ...corpusFlags,
    "--draft-from",
    "field-notes",
    "--out",
    out,
  ]);

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("could not be opened for its page count");
  expect(result.stderr).toContain("broken.pdf");
  expect(existsSync(out)).toBe(false);
  expect(existsSync(corpus)).toBe(false);
  expect(received).toHaveLength(0);
});

test("an over-ceiling multi-sample estimate names --draft-from, with --corpus when it is absent", async () => {
  const second = join(directory, "second-notes.txt");
  writeFileSync(second, "Second visit: chain replaced again.\n");
  const corpus = join(directory, "over-ceiling-corpus");
  const withCorpus = await runInit([
    direct,
    second,
    ...requiredFlags,
    "--corpus",
    corpus,
    ...corpusFlags,
    "--max-spend",
    "0.000001",
  ]);
  expect(withCorpus.status).toBe(2);
  expect(withCorpus.stdout).toBe("");
  expect(withCorpus.stderr).toContain("above the ceiling");
  expect(withCorpus.stderr).toContain("--max-spend");
  expect(withCorpus.stderr).toContain("draft from fewer samples with --draft-from");
  expect(existsSync(corpus)).toBe(false);

  const withoutCorpus = await runInit([
    direct,
    second,
    ...requiredFlags,
    "--max-spend",
    "0.000001",
  ]);
  expect(withoutCorpus.status).toBe(2);
  expect(withoutCorpus.stderr).toContain("with --corpus and draft from a few with --draft-from");

  const single = await runInit([direct, ...requiredFlags, "--max-spend", "0.000001"]);
  expect(single.status).toBe(2);
  expect(single.stderr).not.toContain("--draft-from");
  expect(received).toHaveLength(0);
});

test("exhaustion saves every rejected reply verbatim beside --out, outside the corpus, and success saves none", async () => {
  // Every attempt returns this exact text; it is never valid JSON.
  const malformed = '[{"draft": "broken",';
  const rawReplies = join(directory, "raw-reply.txt");
  writeFileSync(rawReplies, malformed);
  const out = join(directory, "draft.json");
  const corpus = join(directory, "rejected-corpus");
  const result = await runInit(
    [
      direct,
      "--backend",
      "claude-cli",
      "--model",
      "claude-haiku-5-5",
      "--max-retries",
      "1",
      "--out",
      out,
      "--corpus",
      corpus,
      ...corpusFlags,
    ],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_RAW: rawReplies,
        RIBO_TEST_SENTINEL: "env-secret-sentinel-value",
      },
    },
  );

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("after 2 attempt(s)");
  // The failure names where the diagnostics went: one file per attempt.
  const named = result.stderr.match(/saved verbatim under (\S+)\./u)?.[1];
  expect(named).toBeDefined();
  const files = readdirSync(named!);
  expect(files).toEqual(["rejected-1.txt", "rejected-2.txt"]);
  for (const file of files) {
    expect(readFileSync(join(named!, file), "utf8")).toBe(malformed);
    expect(readFileSync(join(named!, file), "utf8")).not.toContain("env-secret-sentinel-value");
  }
  // Beside --out, never inside the corpus folder (which a failed run never creates).
  expect(named!.startsWith(directory)).toBe(true);
  expect(named!).toContain("draft.json.rejected-");
  expect(existsSync(corpus)).toBe(false);

  // A stub that succeeds leaves none.
  const okOut = join(directory, "ok.json");
  const ok = await runInit(
    [direct, "--backend", "claude-cli", "--model", "claude-haiku-5-5", "--out", okOut],
    {
      env: {
        PATH: `${stubDirectory}${delimiter}${process.env["PATH"] ?? ""}`,
        HOME: process.env["HOME"] ?? "",
        STUB_LOG: stubLog,
      },
    },
  );
  expect(ok.status).toBe(0);
  expect(ok.stderr).not.toContain("saved verbatim under");
  // The success run added no diagnostics directory of its own; the failed run's
  // remains, saved on purpose for the operator to read.
  expect(readdirSync(directory).filter((name) => name.includes(".rejected-"))).toHaveLength(1);
});
