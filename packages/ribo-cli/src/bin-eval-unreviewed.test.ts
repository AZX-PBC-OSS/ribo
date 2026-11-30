import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { buildCliOnce } from "./test-support/build-once.js";

import { readEvalRunRecords } from "./index.js";
import { loadCorpus } from "./corpus/loader.js";
import { reviewCoverage } from "./eval/judgeable.js";
import { replyForSchema } from "./eval/test-support/stub-chat.js";
import {
  copiedCorpus,
  corpusWithNoTextLayerDocument,
  editJson,
  FIXTURE_CORPUS,
  removeTemporaries,
} from "./eval/test-support/corpus.js";

/**
 * @file Eval's refusal to judge unreviewed proposals (R5): a corpus with no
 * judgeable expectation is refused before transcription, estimate or any
 * model call, and a partly reviewed corpus runs while reporting what its
 * pending proposals contribute to no rate.
 *
 * The suite drives the BUILT bin against a local stub HTTP server — no real
 * model, no credential, no network beyond the loopback — and proves the
 * pre-spend ordering with a document case whose PDF has no text layer: had
 * transcription run, its own refusal would replace the guard's.
 */

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const BIN = join(REPO_ROOT, "packages", "ribo-cli", "dist", "bin.js");

vi.setConfig({ testTimeout: 30_000 });

/** The wire body the stub server reads: the schema the request asks for. */
interface WireBody {
  readonly response_format: {
    readonly json_schema: { readonly name: string; readonly schema: Record<string, unknown> };
  };
}

let server: Server;
let baseUrl: string;
let workDir: string;
/** Every request the stub server received, since the last run. */
const received: WireBody[] = [];

beforeAll(async () => {
  buildCliOnce();
  workDir = mkdtempSync(join(tmpdir(), "ribo-eval-unreviewed-"));
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as WireBody;
      received.push(body);
      const content = replyForSchema(
        body.response_format.json_schema.schema,
        body.response_format.json_schema.name,
      );
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 3, completion_tokens: 5 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the stub server has no TCP port");
  }
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
}, 120_000);

afterAll(async () => {
  removeTemporaries();
  rmSync(workDir, { recursive: true, force: true });
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

afterEach(() => {
  removeTemporaries();
});

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Drive the built bin, resetting the request counter and setting the stub endpoint. */
const run = async (args: readonly string[]): Promise<Run> => {
  received.length = 0;
  const child = spawn(process.execPath, [BIN, "eval", ...args], {
    env: {
      ...process.env,
      OPENAI_BASE_URL: baseUrl,
      OPENAI_API_KEY: "test-key",
    },
    cwd: workDir,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code));
  });
  return { status, stdout, stderr };
};

/** The flags every run carries: the corpus, the backend and the model. */
const baseArgs = (corpus: string): string[] => [
  "--corpus",
  corpus,
  "--backend",
  "openai-compatible",
  "--model",
  "ribo-test",
  "--strategy",
  "single-shot",
];

/**
 * Turn every expectation entry of every case into a pending proposal, and
 * drop the scoped defaults — a covering default is itself a judged claim,
 * so a corpus keeping one is not all-pending.
 * @param dir - The corpus directory to rewrite in place.
 */
const proposeEverythingPending = (dir: string): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const caseFile = join(dir, entry.name, "case.json");
    editJson(caseFile, (document) => {
      const inputs = document["inputs"] as readonly { file: string }[];
      const expected = document["expected"] as Record<string, Record<string, unknown>>;
      for (const [path, leaf] of Object.entries(expected)) {
        expected[path] =
          leaf["status"] === "asserted"
            ? {
                ...leaf,
                proposal: {
                  status: "asserted",
                  value: leaf["value"],
                  evidence: {
                    quote:
                      typeof leaf["sourceSpan"] === "string"
                        ? leaf["sourceSpan"]
                        : "the proposed quote",
                    input: inputs[0]!.file,
                  },
                  backend: "stub-backend",
                  model: "stub-model",
                  proposedAt: "2026-11-13T09:00:00.000Z",
                },
                review: "pending",
              }
            : {
                ...leaf,
                proposal: {
                  status: "declared-absent",
                  backend: "stub-backend",
                  model: "stub-model",
                  proposedAt: "2026-11-13T09:00:00.000Z",
                },
                review: "pending",
              };
      }
      delete document["defaults"];
    });
  }
};

test("an all-pending corpus exits 2 before transcription, estimate or any model call", async () => {
  // The no-text-layer PDF is the tripwire: had eval reached transcription,
  // the document path's own refusal would replace the guard's.
  const corpus = corpusWithNoTextLayerDocument();
  proposeEverythingPending(corpus);

  const result = await run(baseArgs(corpus));

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("ribo corpus review");
  expect(result.stderr).not.toContain("spend estimate");
  expect(result.stderr).not.toContain("no-text-layer");
  expect(received).toHaveLength(0);
});

test("an expectation-free corpus exits 2 the same way, naming ribo corpus propose", async () => {
  const corpus = corpusWithNoTextLayerDocument();
  for (const entry of readdirSync(corpus, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    editJson(join(corpus, entry.name, "case.json"), (document) => {
      document["expected"] = {};
      delete document["defaults"];
    });
  }

  const result = await run(baseArgs(corpus));

  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("ribo corpus propose");
  expect(result.stderr).not.toContain("spend estimate");
  expect(result.stderr).not.toContain("no-text-layer");
  expect(received).toHaveLength(0);
});

/**
 * A corpus whose every case holds both judged and pending cells: one
 * hand-written entry and one pending proposal per case, the rest of each
 * case's leaves resolved through the covering service default.
 */
const mixedCorpus = (): string =>
  copiedCorpus(FIXTURE_CORPUS, (dir) => {
    rmSync(join(dir, "service-sheet"), { recursive: true, force: true });
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      editJson(join(dir, entry.name, "case.json"), (document) => {
        document["expected"] = {
          // Judged: hand-written, no proposal.
          "frame.material": { status: "asserted", value: "steel", sourceSpan: "steel frame" },
          // Pending: the model's answer, never reviewed.
          "frame.serial": {
            status: "asserted",
            value: "BW-4471",
            proposal: {
              status: "asserted",
              value: "BW-4471",
              evidence: { quote: "serial number BW-4471", input: "input.txt" },
              backend: "stub-backend",
              model: "stub-model",
              proposedAt: "2026-11-13T09:00:00.000Z",
            },
            review: "pending",
          },
        };
        document["defaults"] = [{ scope: "service", status: "declared-absent" }];
      });
    }
  });

test("a partly reviewed corpus runs, and its stderr counts what stays unjudged", async () => {
  const corpus = mixedCorpus();
  // The counts come from the same seam the bin reads, so the stderr line and
  // the coverage can never disagree.
  const coverage = reviewCoverage(loadCorpus(corpus));
  expect(coverage.cases).toBe(2);
  // Every case holds at least one pending cell.
  expect(coverage.pendingCases).toBe(2);
  expect(coverage.pendingCells).toBe(2);
  expect(coverage.judgedCells).toBe(6);

  const result = await run(baseArgs(corpus));

  expect(result.status).toBe(0);
  expect(result.stderr).toContain("spend estimate");
  // The warning states the pending total, the cases holding pending cells,
  // and the judged total — never the fully-unjudgeable-case count, which
  // reads as a contradiction when every case holds a judged cell too.
  expect(result.stderr).toContain(
    `${coverage.pendingCells} pending proposal cells across ${coverage.pendingCases} of ` +
      `${coverage.cases} cases will not be judged`,
  );
  expect(result.stderr).toContain(`${coverage.judgedCells} judged cells will be`);
  expect(result.stderr).toContain("the rates cover the reviewed cells only");
  expect(result.stderr).toContain("not a measurement of the pending ones");
  expect(result.stderr).toContain("ribo corpus review");
  expect(received.length).toBeGreaterThan(0);
});

/** An `--out` directory for a run's records, outside the assertions' way. */
const recordsDir = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `ribo-eval-${name}-`));
  return dir;
};

test("eval prints and records the provisional accuracy beside the unchanged reviewed rates", async () => {
  // Two copies of the same mixed corpus: one as reviewed, one with every
  // pending entry flipped to confirmed — the blanket acceptance the
  // provisional figure models, written the way a reviewer's own would be.
  const pending = mixedCorpus();
  const accepted = mixedCorpus();
  for (const entry of readdirSync(accepted, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    editJson(join(accepted, entry.name, "case.json"), (document) => {
      const expected = document["expected"] as Record<string, Record<string, unknown>>;
      for (const [path, leaf] of Object.entries(expected)) {
        if (leaf["review"] === "pending") expected[path] = { ...leaf, review: "confirmed" };
      }
    });
  }
  const pendingOut = recordsDir("provisional-pending");
  const acceptedOut = recordsDir("provisional-accepted");

  const pendingRun = await run([...baseArgs(pending), "--out", pendingOut]);
  expect(pendingRun.status).toBe(0);
  // The provisional line is printed beside the reviewed totals line, and it
  // says it is provisional and does not replace the reviewed rates.
  expect(pendingRun.stderr).toContain("provisional accuracy over all");
  expect(pendingRun.stderr).toContain("counted as accepted");
  expect(pendingRun.stderr).toContain("the reviewed rates above stand");

  const acceptedRun = await run([...baseArgs(accepted), "--out", acceptedOut]);
  expect(acceptedRun.status).toBe(0);

  const pendingRecords = readEvalRunRecords(pendingOut);
  const acceptedRecords = readEvalRunRecords(acceptedOut);
  const pendingRecord = pendingRecords[0]!;
  const acceptedRecord = acceptedRecords[0]!;
  // The recorded provisional figure IS the rate with the pending cells
  // counted as accepted — the same results, rescored over the flipped corpus.
  expect(pendingRecord.provisional).toBeDefined();
  expect(pendingRecord.provisional!.accuracyOverAll).toBe(acceptedRecord.totals.accuracyOverAll);
  // The reviewed totals answer the reviewed question only — the pending cells
  // are excluded, so they judge fewer cells than the blanket acceptance.
  expect(pendingRecord.totals.judged).toBeLessThan(acceptedRecord.totals.judged);

  rmSync(pendingOut, { recursive: true, force: true });
  rmSync(acceptedOut, { recursive: true, force: true });
});
