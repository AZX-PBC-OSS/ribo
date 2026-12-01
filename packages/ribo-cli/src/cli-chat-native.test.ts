/**
 * @file The CLI backends' native schema passing (ADR 0060): a request with a
 * `json_schema` response format reaches `claude` as `--output-format json
 * --json-schema` and `codex` as `--output-schema <temp file>`, claude's
 * structured-output envelope is unwrapped and its failure subtype counts as a
 * rejected attempt, and a schema refusal falls back to the prompt-described
 * path for the rest of the call. `spawn` is injected — no real binary, no
 * network, no credential.
 */

import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { spawn } from "node:child_process";

import { describe, expect, test, vi } from "vitest";

import type { ChatRequest } from "@azx/ribo-core";

import { cliChat } from "./cli-chat.js";
import type { CliShapeResult } from "./cli-chat.js";

/** A request whose schema carries a `$schema` key — which claude refuses — so the native path
 *  must strip it, and enough structure for ajv to validate a reply against. */
const sampleRequest: ChatRequest = {
  model: "test-model",
  messages: [
    { role: "system", content: "SYSTEM-INSTRUCTIONS-MARKER" },
    { role: "user", content: "TRANSCRIPT-TEXT-MARKER" },
  ],
  responseFormat: {
    type: "json_schema",
    json_schema: {
      name: "t",
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
      strict: true,
    },
  },
};

/** The schema the native path must hand the CLI: the request's own, without any `$schema`. */
const expectedNativeSchema = JSON.stringify({
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
});

/** The prompt embeds the schema pretty-printed, as the request carries it. */
const prettyRequestSchema = JSON.stringify(
  sampleRequest.responseFormat.json_schema.schema,
  null,
  2,
);

const claudeEnvelope = (inner: unknown, subtype = "success"): string =>
  JSON.stringify({ type: "result", subtype, structured_output: inner });

class FakeStdin extends EventEmitter {
  private readonly chunks: Buffer[] = [];
  ended = false;
  write(chunk: string): boolean {
    this.chunks.push(Buffer.from(chunk));
    return true;
  }
  end(): void {
    this.ended = true;
  }
  get text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

interface ScriptedResult {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

interface RecordedCall {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly stdin: FakeStdin;
}

function fakeSpawn(script: (call: RecordedCall, callIndex: number) => ScriptedResult): {
  spawnImpl: typeof spawn;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const spawnImpl = ((cmd: string, args: readonly string[]) => {
    const callIndex = calls.length;
    const stdin = new FakeStdin();
    const call: RecordedCall = { cmd, args, stdin };
    calls.push(call);
    const child = new EventEmitter();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    Object.assign(child, { stdout, stderr, stdin, kill: vi.fn() });
    queueMicrotask(() => {
      const result = script(call, callIndex);
      if (result.stdout !== undefined) stdout.emit("data", Buffer.from(result.stdout));
      if (result.stderr !== undefined) stderr.emit("data", Buffer.from(result.stderr));
      child.emit("close", result.exitCode ?? 0);
    });
    return child;
  }) as unknown as typeof spawn;
  return { spawnImpl, calls };
}

describe("claude passes the schema natively", () => {
  test("the argv carries --output-format json and --json-schema with the $schema-less schema", async () => {
    const { spawnImpl, calls } = fakeSpawn(() => ({ stdout: claudeEnvelope({ ok: true }) }));
    const chat = cliChat({ backend: "claude", spawnImpl });

    await chat.complete(sampleRequest);

    expect(calls).toHaveLength(1);
    const args = calls[0]!.args;
    const schemaIndex = args.indexOf("--json-schema");
    expect(schemaIndex).toBeGreaterThan(-1);
    expect(args[schemaIndex + 1]).toBe(expectedNativeSchema);
    expect(args.indexOf("--output-format")).toBeGreaterThan(-1);
    expect(args[args.indexOf("--output-format") + 1]).toBe("json");
  });

  test("a structured_output envelope is unwrapped into the completion, on the first attempt", async () => {
    const { spawnImpl, calls } = fakeSpawn(() => ({ stdout: claudeEnvelope({ ok: true }) }));
    const shapeResults: CliShapeResult[] = [];
    const rejected: string[] = [];
    const chat = cliChat({
      backend: "claude",
      spawnImpl,
      onShapeResult: (r) => shapeResults.push(r),
      onRejectedReply: (reply) => rejected.push(reply),
    });

    const completion = await chat.complete(sampleRequest);

    expect(completion).toEqual({ content: '{"ok":true}' });
    expect(calls).toHaveLength(1);
    expect(shapeResults).toEqual([{ backend: "claude", attempts: 1, conforming: true }]);
    expect(rejected).toEqual([]);
  });

  test("a structured-output failure subtype is a rejected attempt: recorded verbatim, then retried", async () => {
    const failure = claudeEnvelope(undefined, "error_max_structured_output_retries");
    const { spawnImpl, calls } = fakeSpawn((call, i) =>
      i === 0 ? { stdout: failure } : { stdout: claudeEnvelope({ ok: true }) },
    );
    const shapeResults: CliShapeResult[] = [];
    const rejected: string[] = [];
    const chat = cliChat({
      backend: "claude",
      spawnImpl,
      onShapeResult: (r) => shapeResults.push(r),
      onRejectedReply: (reply) => rejected.push(reply),
    });

    const completion = await chat.complete(sampleRequest);

    expect(completion).toEqual({ content: '{"ok":true}' });
    expect(calls).toHaveLength(2);
    expect(rejected).toEqual([failure]);
    expect(calls[1]!.stdin.text).toContain("did NOT conform");
    expect(calls[1]!.stdin.text).toContain("error_max_structured_output_retries");
    expect(shapeResults).toEqual([{ backend: "claude", attempts: 2, conforming: true }]);
  });

  test("a schema refusal falls back to the prompt-described path for the rest of the call", async () => {
    const { spawnImpl, calls } = fakeSpawn((_call, i) =>
      i === 0
        ? {
            stderr: "Error: not a valid JSON Schema: oneOf is not supported",
            exitCode: 1,
          }
        : { stdout: '{"ok":true}' },
    );
    const shapeResults: CliShapeResult[] = [];
    const chat = cliChat({
      backend: "claude",
      spawnImpl,
      onShapeResult: (r) => shapeResults.push(r),
    });

    const completion = await chat.complete(sampleRequest);

    expect(completion).toEqual({ content: '{"ok":true}' });
    expect(calls).toHaveLength(2);
    // The fallback attempt speaks the old dialect: plain stdout, no schema flag.
    expect(calls[1]!.args).not.toContain("--json-schema");
    expect(calls[1]!.args[calls[1]!.args.indexOf("--output-format") + 1]).toBe("text");
    // The prompt still describes the contract in words.
    expect(calls[1]!.stdin.text).toContain("JSON SCHEMA:");
    expect(calls[1]!.stdin.text).toContain(prettyRequestSchema);
    expect(shapeResults).toEqual([{ backend: "claude", attempts: 2, conforming: true }]);
  });
});

describe("codex passes the schema natively", () => {
  test("the argv carries --output-schema pointing at a temp file holding the $schema-less schema", async () => {
    // The file is written before the child spawns and is gone after the call, so its
    // content is read at spawn time — what the child itself would have read.
    let schemaInFile: string | undefined;
    const { spawnImpl, calls } = fakeSpawn((call) => {
      const schemaPath = call.args[call.args.indexOf("--output-schema") + 1];
      if (schemaPath !== undefined) schemaInFile = readFileSync(schemaPath, "utf8");
      return { stdout: '{"ok":true}' };
    });
    const chat = cliChat({ backend: "codex", spawnImpl });

    await chat.complete(sampleRequest);

    expect(calls).toHaveLength(1);
    const args = calls[0]!.args;
    const schemaIndex = args.indexOf("--output-schema");
    expect(schemaIndex).toBeGreaterThan(-1);
    expect(args[schemaIndex + 1]!.endsWith("schema.json")).toBe(true);
    expect(schemaInFile).toBe(expectedNativeSchema);
  });

  test("a schema refusal falls back to the prompt-described path, which still succeeds", async () => {
    const { spawnImpl, calls } = fakeSpawn((_call, i) =>
      i === 0
        ? { stderr: 'error: invalid_json_schema "oneOf is not supported"', exitCode: 1 }
        : { stdout: '{"ok":true}' },
    );
    const shapeResults: CliShapeResult[] = [];
    const chat = cliChat({
      backend: "codex",
      spawnImpl,
      onShapeResult: (r) => shapeResults.push(r),
    });

    const completion = await chat.complete(sampleRequest);

    expect(completion).toEqual({ content: '{"ok":true}' });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args).not.toContain("--output-schema");
    expect(calls[1]!.stdin.text).toContain("JSON SCHEMA:");
    expect(calls[1]!.stdin.text).toContain(prettyRequestSchema);
    expect(shapeResults).toEqual([{ backend: "codex", attempts: 2, conforming: true }]);
  });
});

test("in native mode the prompt still states the contract in words", async () => {
  const { spawnImpl, calls } = fakeSpawn(() => ({ stdout: '{"ok":true}' }));
  const chat = cliChat({ backend: "codex", spawnImpl });

  await chat.complete(sampleRequest);

  const prompt = calls[0]!.stdin.text;
  expect(prompt).toContain("conforms EXACTLY");
  expect(prompt).toContain(prettyRequestSchema);
});
