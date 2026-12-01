/**
 * @file Schema-init spend bounds include the complete sample prompt and every
 * semantic, transport and CLI attempt, with refusal before backend work.
 */
import { EventEmitter } from "node:events";
import type { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ChatClient, ChatRequest, DocumentCapture, Transcriber } from "@azx/ribo-core";

import { LOCAL_ENDPOINT_STATEMENT, priceTokens } from "./eval/pricing.js";
import { AUTHORING_CLI_SHAPE_ATTEMPTS, prepareOperatorBackend } from "./operator/backend.js";
import { OperatorError } from "./operator/error.js";
import {
  CHARS_PER_TOKEN,
  DEFAULT_COMPLETION_TOKENS,
  estimateFixedCallSpend,
} from "./operator/spend.js";
import type { FixedCallSpendEstimate } from "./operator/spend.js";
import { runSchemaInitCommand, SCHEMA_INIT_MAX_RETRIES_DEFAULT } from "./schema-init/command.js";
import { SCHEMA_INIT_REPAIRS } from "./schema-init.js";
import { initialSchemaInitPrompt } from "./schema-init/prompt.js";
import { loadSchemaInitSamples } from "./schema-init/samples.js";
import type { SchemaInitSample } from "./schema-init/samples.js";

const DIRECT_TEXT = "Address: 1 Main Street\nYear built: 1984\nEvery direct byte is priced.\n";
const TRANSCRIBED_TEXT =
  "Chain replaced on the boiler.\nEvery transcribed word is present in the initial prompt.\n";
const invalidReply = JSON.stringify({
  groups: [{ path: "", description: "An invalid but parseable proposal." }],
  fields: [
    {
      path: "address",
      kind: "string",
      description: "The address.",
      evidence: { source: "field-notes", quote: "this quote is absent" },
      // The strict wire form lists every member; an absent optional one arrives as null.
      optional: null,
      format: null,
      freeText: null,
      enum: null,
    },
  ],
});

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ribo-schema-init-spend-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function capturedStream(): { readonly stream: Writable; readonly text: () => string } {
  let text = "";
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

class FakeStdin extends EventEmitter {
  write(_chunk: string): boolean {
    return true;
  }
  end(): void {}
}

/** Two transient exits precede each wire-invalid reply. */
function exhaustingSpawn(): { readonly spawnImpl: typeof spawn; readonly calls: () => number } {
  let calls = 0;
  const spawnImpl = (() => {
    calls += 1;
    const child = new EventEmitter();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    Object.assign(child, { stdout, stderr, stdin: new FakeStdin(), kill: vi.fn() });
    queueMicrotask(() => {
      if (calls % 3 !== 0) {
        stderr.emit("data", Buffer.from("transient schema-init stub exit"));
        child.emit("close", 1);
        return;
      }
      stdout.emit("data", Buffer.from("{}"));
      child.emit("close", 0);
    });
    return child;
  }) as unknown as typeof spawn;
  return { spawnImpl, calls: () => calls };
}

/** A spawn that always answers a wire-conforming but root-less proposal. */
function missingRootSpawn(): { readonly spawnImpl: typeof spawn; readonly calls: () => number } {
  let calls = 0;
  const spawnImpl = (() => {
    calls += 1;
    const child = new EventEmitter();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    Object.assign(child, { stdout, stderr, stdin: new FakeStdin(), kill: vi.fn() });
    queueMicrotask(() => {
      // A claude native reply is a JSON envelope: the reply object rides `structured_output`.
      stdout.emit(
        "data",
        Buffer.from(JSON.stringify({ type: "result", subtype: "success", structured_output: {} })),
      );
      child.emit("close", 0);
    });
    return child;
  }) as unknown as typeof spawn;
  return { spawnImpl, calls: () => calls };
}

function observedPromptChars(request: ChatRequest): number {
  const messages = request.messages.reduce(
    (total, message) => total + message.content.length + 8,
    0,
  );
  return messages + JSON.stringify(request.responseFormat.json_schema.schema).length;
}

async function sources(): Promise<readonly string[]> {
  const direct = join(directory, "field-notes.txt");
  await writeFile(direct, DIRECT_TEXT);
  const caseDirectory = join(directory, "document-case");
  await mkdir(caseDirectory);
  await writeFile(join(caseDirectory, "input.pdf"), new Uint8Array([1, 2, 3]));
  await writeFile(
    join(caseDirectory, "case.json"),
    JSON.stringify({
      id: "document-case",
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
  return [direct, caseDirectory];
}

test("the default estimate equals the pre-T5 formula and alternating failures share one budget", async () => {
  const inputs = await sources();
  const process = exhaustingSpawn();
  const preflight = vi.fn(async () => {});
  const transcribe = vi.fn((capture: DocumentCapture) =>
    Promise.resolve({
      recordingId: capture.id,
      text: TRANSCRIBED_TEXT,
      engine: "schema-init-stub",
    }),
  );
  const transcriber: Transcriber<DocumentCapture> = {
    engine: "schema-init-stub",
    capability: () => Promise.resolve({ status: "ready" }),
    transcribe,
  };
  let loaded: readonly SchemaInitSample[] = [];
  const loadSamples = async (paths: readonly string[]): Promise<readonly SchemaInitSample[]> => {
    loaded = await loadSchemaInitSamples(paths, { transcriber });
    return loaded;
  };
  const requests: ChatRequest[] = [];
  const actualUsage: { promptTokens: number; completionTokens: number }[] = [];
  const estimates: FixedCallSpendEstimate[] = [];
  let pricedInput: Parameters<typeof estimateFixedCallSpend>[0] | undefined;
  const stdout = capturedStream();
  const stderr = capturedStream();

  const prepareBackend = async (
    options: Parameters<typeof prepareOperatorBackend>[0],
  ): Promise<ChatClient | undefined> => {
    const client = await prepareOperatorBackend({
      ...options,
      preflightImpl: preflight,
      spawnImpl: process.spawnImpl,
    });
    if (client === undefined) return undefined;
    return {
      async complete(request, callOptions) {
        requests.push(request);
        const completion = await client.complete(request, callOptions);
        const usage = {
          promptTokens: Math.ceil(observedPromptChars(request) / CHARS_PER_TOKEN),
          completionTokens: request.maxTokens ?? DEFAULT_COMPLETION_TOKENS,
        };
        actualUsage.push(usage);
        return { ...completion, usage };
      },
    };
  };

  await expect(
    runSchemaInitCommand(
      inputs,
      { backend: "claude-cli", model: "claude-haiku-5-5", maxSpend: 1000 },
      {
        cwd: directory,
        env: {},
        stdout: stdout.stream,
        stderr: stderr.stream,
        confirmation: null,
        loadSamples,
        prepareBackend,
        retryDelay: async () => {},
        estimateSpend: (input) => {
          const estimate = estimateFixedCallSpend(input);
          estimates.push(estimate);
          pricedInput = input;
          return estimate;
        },
      },
    ),
  ).rejects.toThrow(/no schema-conforming draft after 3 attempt/u);

  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(estimates).toHaveLength(1);
  const estimate = estimates[0]!;
  // Transport failures and non-conforming replies share the one budget: the
  // shape layer prices as one over `1 + maxRetries` attempts per call.
  expect(estimate.budget).toEqual({
    initialCalls: 1,
    semanticRepairs: SCHEMA_INIT_REPAIRS,
    transportRetries: SCHEMA_INIT_MAX_RETRIES_DEFAULT,
    cliShapeAttempts: 1,
  });
  expect(estimate.worstCaseCalls).toBe(
    (1 + SCHEMA_INIT_REPAIRS) * (1 + SCHEMA_INIT_MAX_RETRIES_DEFAULT),
  );
  // The alternating stub — two transient exits, then a wire-invalid reply —
  // stops at the shared bound: one call, `1 + maxRetries` spawns in total.
  expect(requests).toHaveLength(1);
  const expectedInitial = initialSchemaInitPrompt(loaded, "claude-haiku-5-5");
  expect(requests[0]).toEqual(expectedInitial);
  expect(process.calls()).toBe(1 + SCHEMA_INIT_MAX_RETRIES_DEFAULT);
  expect(process.calls()).toBeLessThanOrEqual(estimate.worstCaseCalls);
  expect(requests[0]?.messages.map((message) => message.content).join("\n")).toContain(DIRECT_TEXT);
  expect(requests[0]?.messages.map((message) => message.content).join("\n")).toContain(
    TRANSCRIBED_TEXT,
  );
  expect(preflight).toHaveBeenCalledTimes(1);
  expect(stdout.text()).toBe("");

  // The default estimate equals the pre-flag formula — the semantic bound over
  // the fixed transport retries at one shape layer — priced on the same
  // inputs, not a hardcoded amount.
  const preT5 = estimateFixedCallSpend({
    ...pricedInput!,
    budget: {
      initialCalls: 1,
      semanticRepairs: SCHEMA_INIT_REPAIRS,
      transportRetries: SCHEMA_INIT_MAX_RETRIES_DEFAULT,
      cliShapeAttempts: AUTHORING_CLI_SHAPE_ATTEMPTS,
    },
  });
  expect(estimate.budget).toEqual(preT5.budget);
  expect(estimate.worstCaseCalls).toBe(preT5.worstCaseCalls);
  expect(estimate.worstCasePromptTokens).toBe(preT5.worstCasePromptTokens);
  expect(estimate.worstCaseCompletionTokens).toBe(preT5.worstCaseCompletionTokens);
  expect(estimate.usd).toBe(preT5.usd);

  const actualPromptTokens = requests.reduce(
    (total, request) => total + Math.ceil(observedPromptChars(request) / CHARS_PER_TOKEN),
    0,
  );
  const actualCompletionTokens = actualUsage.reduce(
    (total, usage) => total + usage.completionTokens,
    0,
  );
  const actualUsd = priceTokens(estimate.price, actualPromptTokens, actualCompletionTokens);
  expect(estimate.worstCasePromptTokens).toBeGreaterThanOrEqual(actualPromptTokens);
  expect(estimate.worstCaseCompletionTokens).toBe(
    estimate.worstCaseCalls * DEFAULT_COMPLETION_TOKENS,
  );
  expect(estimate.worstCaseCompletionTokens).toBeGreaterThanOrEqual(actualCompletionTokens);
  expect(estimate.usd).toBeGreaterThanOrEqual(actualUsd);
  expect(stderr.text()).toContain("semantic repairs +2");
  expect(stderr.text()).toContain("transport retries +2");
  expect(stderr.text()).toContain("CLI shape attempts ×1");
});

test("--max-retries 0 prices the no-retry CLI bound and fails after one attempt with the problem and draft-from guidance", async () => {
  const inputs = await sources();
  const missingRoot = missingRootSpawn();
  const preflight = vi.fn(async () => {});
  const transcriber: Transcriber<DocumentCapture> = {
    engine: "stub",
    capability: () => Promise.resolve({ status: "ready" }),
    transcribe: (capture: DocumentCapture) =>
      Promise.resolve({ recordingId: capture.id, text: TRANSCRIBED_TEXT, engine: "stub" }),
  };
  const estimates: FixedCallSpendEstimate[] = [];
  const stderr = capturedStream();

  const pending = runSchemaInitCommand(
    inputs,
    { backend: "claude-cli", model: "claude-haiku-5-5", maxSpend: 1000, maxRetries: 0 },
    {
      cwd: directory,
      env: {},
      stdout: capturedStream().stream,
      stderr: stderr.stream,
      confirmation: null,
      loadSamples: (paths) => loadSchemaInitSamples(paths, { transcriber }),
      prepareBackend: (options) =>
        prepareOperatorBackend({
          ...options,
          preflightImpl: preflight,
          spawnImpl: missingRoot.spawnImpl,
        }),
      retryDelay: async () => {},
      estimateSpend: (input) => {
        const estimate = estimateFixedCallSpend(input);
        estimates.push(estimate);
        return estimate;
      },
    },
  );
  const error = await pending.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

  expect(error).toBeInstanceOf(OperatorError);
  expect(error).toHaveProperty("message", expect.stringContaining("after 1 attempt(s)"));
  expect(estimates).toHaveLength(1);
  expect(estimates[0]!.budget).toEqual({
    initialCalls: 1,
    semanticRepairs: 2,
    transportRetries: 0,
    cliShapeAttempts: 1,
  });
  // One initial call plus the semantic bound, with no retry multiplier.
  expect(estimates[0]!.worstCaseCalls).toBe(3);
  expect(missingRoot.calls()).toBe(1);
  // The exhaustion message names the last problem and, for a multi-sample
  // draft, points at the smaller-draft fix.
  const message = (error as Error).message;
  expect(message).toContain("required property");
  expect(message).toContain("--draft-from");
});

test("the HTTP path keeps one shape attempt per call and prices its transport retries", async () => {
  const direct = join(directory, "field-notes.txt");
  await writeFile(direct, DIRECT_TEXT);
  const chat: ChatClient = { complete: async () => ({ content: invalidReply }) };
  const estimates: FixedCallSpendEstimate[] = [];

  await expect(
    runSchemaInitCommand(
      [direct],
      { backend: "openai-compatible", model: "gpt-4o", maxSpend: 1000 },
      {
        cwd: directory,
        env: {},
        stdout: capturedStream().stream,
        stderr: capturedStream().stream,
        confirmation: null,
        prepareBackend: async () => chat,
        retryDelay: async () => {},
        estimateSpend: (input) => {
          const estimate = estimateFixedCallSpend(input);
          estimates.push(estimate);
          return estimate;
        },
      },
    ),
  ).rejects.toThrow(/no schema-conforming draft after 3 attempt/u);

  expect(estimates).toHaveLength(1);
  // HTTP has no CLI shape loop: the requested bound normalizes to one, so the
  // priced path is the semantic repairs over the transport retries.
  expect(estimates[0]!.budget).toEqual({
    initialCalls: 1,
    semanticRepairs: 2,
    transportRetries: 2,
    cliShapeAttempts: 1,
  });
  expect(estimates[0]!.worstCaseCalls).toBe(9);
});

test("--max-spend refuses after transcription but before backend preparation, chat or either destination", async () => {
  const inputs = await sources();
  const transcribe = vi.fn((capture: DocumentCapture) =>
    Promise.resolve({ recordingId: capture.id, text: TRANSCRIBED_TEXT, engine: "stub" }),
  );
  const transcriber: Transcriber<DocumentCapture> = {
    engine: "stub",
    capability: () => Promise.resolve({ status: "ready" }),
    transcribe,
  };
  const chat: ChatClient = { complete: vi.fn(async () => ({ content: invalidReply })) };
  const prepareBackend = vi.fn(async () => chat);
  const stdout = capturedStream();
  const stderr = capturedStream();
  const out = join(directory, "refused.json");
  const corpus = join(directory, "refused-corpus");

  const pending = runSchemaInitCommand(
    inputs,
    {
      backend: "openai-compatible",
      model: "gpt-4o",
      responseCap: 128,
      maxSpend: 0.000001,
      out,
      corpus,
      corpusName: "Refused corpus",
      corpusProvenance: "synthetic",
    },
    {
      cwd: directory,
      env: {},
      stdout: stdout.stream,
      stderr: stderr.stream,
      confirmation: null,
      loadSamples: (paths) => loadSchemaInitSamples(paths, { transcriber }),
      prepareBackend,
    },
  );
  await expect(pending).rejects.toBeInstanceOf(OperatorError);
  await expect(pending).rejects.toThrow("above the ceiling");

  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(prepareBackend).not.toHaveBeenCalled();
  expect(chat.complete).not.toHaveBeenCalled();
  expect(stdout.text()).toBe("");
  expect(stderr.text()).toContain("spend estimate");
  await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(corpus)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a CLI backend with a loopback base URL prints no local-endpoint statement", async () => {
  const direct = join(directory, "field-notes.txt");
  await writeFile(direct, DIRECT_TEXT);
  const stdout = capturedStream();
  const stderr = capturedStream();

  // The zero ceiling refuses right after the diagnostic print, so the flag is
  // observed with no backend work at all.
  await expect(
    runSchemaInitCommand(
      [direct],
      { backend: "claude-cli", model: "claude-haiku-5-5", maxSpend: 0 },
      {
        cwd: directory,
        env: { OPENAI_BASE_URL: "http://127.0.0.1:11434/v1" },
        stdout: stdout.stream,
        stderr: stderr.stream,
        confirmation: null,
      },
    ),
  ).rejects.toThrow("above the ceiling");

  expect(stderr.text()).toContain("spend estimate");
  // A CLI backend has no endpoint, so the env's loopback base URL must not
  // word the estimate as a local one.
  expect(stderr.text()).not.toContain(LOCAL_ENDPOINT_STATEMENT);
});

test("the openai-compatible backend still words a loopback base URL as local", async () => {
  const direct = join(directory, "field-notes.txt");
  await writeFile(direct, DIRECT_TEXT);
  const stdout = capturedStream();
  const stderr = capturedStream();

  await expect(
    runSchemaInitCommand(
      [direct],
      { backend: "openai-compatible", model: "gpt-4o", maxSpend: 0 },
      {
        cwd: directory,
        env: { OPENAI_BASE_URL: "http://127.0.0.1:11434/v1" },
        stdout: stdout.stream,
        stderr: stderr.stream,
        confirmation: null,
      },
    ),
  ).rejects.toThrow("above the ceiling");

  expect(stderr.text()).toContain(LOCAL_ENDPOINT_STATEMENT);
});
