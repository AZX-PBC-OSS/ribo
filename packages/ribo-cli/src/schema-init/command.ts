import process from "node:process";
import { statSync } from "node:fs";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";

import { InvalidArgumentError, Option } from "commander";
import type { Command } from "commander";

import { retryAsync } from "@azx/ribo-core";
import type { ChatClient, ChatRequest } from "@azx/ribo-core";

import { colorsFor } from "../colors.js";
import { cliBackendSupportsMaxTokens } from "../cli-chat.js";
import type { CliShapeResult } from "../cli-chat.js";
import type { CorpusProvenance } from "../corpus/manifest.js";
import { terminalConfirmation } from "../eval/spend-prompt.js";
import {
  OPERATOR_BACKENDS,
  cliBackendNameFor,
  isOperatorCliBackend,
  prepareOperatorBackend,
} from "../operator/backend.js";
import { localEndpointLoopback } from "../operator/endpoint.js";
import type { OperatorBackendName } from "../operator/backend.js";
import { OperatorError } from "../operator/error.js";
import {
  assertOperatorOutputIsNew,
  assertOperatorOutputParentExists,
  defaultOperatorDirectoryFileSystem,
  writeOperatorOutput,
} from "../operator/output.js";
import type {
  OperatorDirectoryFileSystem,
  OperatorDirectoryOutputResult,
  OperatorOutputFileSystem,
  OperatorOutputResult,
} from "../operator/output.js";
import {
  DEFAULT_COMPLETION_TOKENS,
  DEFAULT_MAX_SPEND_USD,
  enforceOperatorSpendCeiling,
  estimateFixedCallSpend,
  formatFixedCallSpend,
} from "../operator/spend.js";
import type { FixedCallSpendEstimate, SpendConfirmation } from "../operator/spend.js";
import { initSchema, SCHEMA_INIT_REPAIRS } from "../schema-init.js";
import type { SchemaInitDraft } from "../schema-init.js";
import { initialSchemaInitPrompt, repairSchemaInitPrompt } from "./prompt.js";
import { RejectedReplyLog } from "./rejections.js";
import {
  schemaInitCorpusEntries,
  serializeSchemaInitDocument,
  writeSchemaInitCorpus,
} from "./scaffold.js";
import type { SchemaInitCorpusMetadata } from "./scaffold.js";
import { loadSchemaInitSamples } from "./samples.js";
import type { SchemaInitSample } from "./samples.js";
import { indexSchemaInitSamples } from "./validate.js";

const COMMAND = "ribo schema init";
/**
 * The shared per-call retry budget — transport failures and non-conforming
 * replies draw on the one `--max-retries` value — that the default estimate
 * prices, as on `ribo corpus propose`.
 */
export const SCHEMA_INIT_MAX_RETRIES_DEFAULT = 2;
// Repair turns quote the prior response; reserve for content at the completion cap.
const COMPLETION_CHARS_PER_TOKEN = 16;

export interface SchemaInitFlags {
  readonly backend: OperatorBackendName;
  readonly model: string;
  readonly out?: string;
  readonly corpus?: string;
  readonly corpusName?: string;
  readonly corpusProvenance?: CorpusProvenance;
  /** Repeatable: the loaded sample names the draft reads; every sample still scaffolds. */
  readonly draftFrom?: readonly string[];
  readonly capturedAt?: string;
  readonly timeout?: number;
  readonly responseCap?: number;
  readonly maxRetries?: number;
  readonly maxSpend?: number;
  readonly yes?: boolean;
}

interface CommandOutputStream extends NodeJS.WritableStream {
  readonly isTTY?: boolean;
}

export interface SchemaInitRunDependencies {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: CommandOutputStream;
  readonly stderr?: CommandOutputStream;
  readonly loadSamples?: (
    sources: readonly string[],
    options: { readonly capturedAt: string },
  ) => Promise<readonly SchemaInitSample[]>;
  readonly prepareBackend?: typeof prepareOperatorBackend;
  readonly estimateSpend?: typeof estimateFixedCallSpend;
  readonly enforceCeiling?: typeof enforceOperatorSpendCeiling;
  /** Null disables terminal prompting; absence derives it from the injected streams. */
  readonly confirmation?: SpendConfirmation | null;
  readonly retryDelay?: (ms: number) => Promise<void>;
  readonly clock?: () => Date;
  readonly draftSchema?: typeof initSchema;
  readonly outputFs?: OperatorOutputFileSystem;
  readonly directoryFs?: OperatorDirectoryFileSystem;
}

export interface SchemaInitRunResult {
  readonly draft: SchemaInitDraft;
  readonly estimate: FixedCallSpendEstimate;
  readonly output: OperatorOutputResult;
  readonly corpusOutput?: OperatorDirectoryOutputResult;
}

const parseResponseCap = (value: string): number => {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InvalidArgumentError(`expected a positive integer, but got "${value}"`);
  }
  return Number(value);
};

const parseTimeout = (value: string): number => {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InvalidArgumentError(
      `expected a positive integer number of seconds, but got "${value}"`,
    );
  }
  return Number(value);
};

const parseSpend = (value: string): number => {
  if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) {
    throw new InvalidArgumentError(`expected a non-negative dollar amount, but got "${value}"`);
  }
  return Number(value);
};

const parseMaxRetries = (value: string): number => {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InvalidArgumentError(
      `expected a non-negative integer number of retries, but got "${value}"`,
    );
  }
  return Number(value);
};

// An ISO 8601 datetime, not a bare date and not a lax Date.parse accept: the
// instant is persisted into capture records, so its shape is part of the format.
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** `--draft-from` is repeatable: each occurrence adds one sample name, in order. */
const collectDraftFrom = (value: string, previous: readonly string[]): readonly string[] => [
  ...previous,
  value,
];

const parseCapturedAt = (value: string): string => {
  if (!ISO_DATETIME.test(value) || Number.isNaN(Date.parse(value))) {
    throw new InvalidArgumentError(
      `expected an ISO 8601 datetime such as 2026-06-01T09:00:00Z, but got "${value}" ` +
        "(fix: pass --captured-at as an ISO 8601 datetime, or drop it to stamp the run instant)",
    );
  }
  return value;
};

function writeDiagnostic(stream: CommandOutputStream, text: string): void {
  for (const line of text.split("\n")) {
    if (line.length > 0) stream.write(`${COMMAND}: ${line}\n`);
  }
}

/**
 * The exact-name drafting subset: `--draft-from` values match loaded sample
 * names exactly and in the order passed, with a repeat name drafting once.
 * Without the flag every sample drafts — the byte-identical pre-flag run.
 */
function selectDraftSamples(
  samples: readonly SchemaInitSample[],
  draftFrom: readonly string[] | undefined,
): readonly SchemaInitSample[] {
  if (draftFrom === undefined || draftFrom.length === 0) return samples;
  const byName = new Map(samples.map((sample) => [sample.name, sample]));
  const selected: SchemaInitSample[] = [];
  for (const name of draftFrom) {
    const sample = byName.get(name);
    if (sample === undefined) {
      const names = samples.map((candidate) => `"${candidate.name}"`).join(", ");
      throw new OperatorError(
        `--draft-from "${name}" matches no passed sample — the loaded samples are ${names} ` +
          "(fix: name a sample by its loaded name, or drop --draft-from to draft from every sample)",
      );
    }
    if (!selected.includes(sample)) selected.push(sample);
  }
  return selected;
}

function requestChars(request: ChatRequest): number {
  const messageChars = request.messages.reduce(
    (total, message) => total + message.content.length + 8,
    0,
  );
  return messageChars + JSON.stringify(request.responseFormat.json_schema.schema).length;
}

function repairGrowthChars(base: ChatRequest, completionTokens: number): number {
  const previousReply = "x".repeat(completionTokens * COMPLETION_CHARS_PER_TOKEN);
  const feedback = "x".repeat(completionTokens);
  const repaired = repairSchemaInitPrompt(base, previousReply, [feedback], SCHEMA_INIT_REPAIRS);
  return Math.max(0, requestChars(repaired) - requestChars(base));
}

function withCallPolicy(
  chat: ChatClient,
  maxTokens: number | undefined,
  maxRetries: number,
  retryDelay: ((ms: number) => Promise<void>) | undefined,
): ChatClient {
  return {
    complete: (request, callOptions) =>
      retryAsync(
        () =>
          chat.complete(maxTokens === undefined ? request : { ...request, maxTokens }, callOptions),
        {
          maxRetries,
          ...(retryDelay === undefined ? {} : { delay: retryDelay }),
          ...(callOptions?.signal === undefined ? {} : { signal: callOptions.signal }),
        },
      ),
  };
}

function validateFlags(flags: SchemaInitFlags, cwd: string): SchemaInitCorpusMetadata | undefined {
  if (flags.capturedAt !== undefined) parseCapturedAt(flags.capturedAt);
  if (flags.responseCap !== undefined && isOperatorCliBackend(flags.backend)) {
    if (!cliBackendSupportsMaxTokens(cliBackendNameFor(flags.backend))) {
      throw new OperatorError(
        `--response-cap is not supported on the ${flags.backend} backend — a CLI cannot cap ` +
          "generated tokens (fix: drop --response-cap, or use --backend openai-compatible)",
      );
    }
  }
  if (flags.timeout !== undefined && !isOperatorCliBackend(flags.backend)) {
    throw new OperatorError(
      `--timeout is not supported on the ${flags.backend} backend — the HTTP transport has no ` +
        "per-call timeout (fix: drop --timeout, or use --backend claude-cli or codex-cli)",
    );
  }
  if (flags.corpus === undefined) {
    if (flags.corpusName !== undefined || flags.corpusProvenance !== undefined) {
      throw new OperatorError(
        "--corpus-name and --corpus-provenance require --corpus (fix: name a new corpus directory, " +
          "or drop its metadata flags)",
      );
    }
    // Drafting from a subset only differs from drafting from everything when
    // the non-drafting samples still scaffold into a corpus.
    if (flags.draftFrom !== undefined && flags.draftFrom.length > 0) {
      throw new OperatorError(
        "--draft-from requires --corpus — without one there is nothing to scaffold, so drafting " +
          "from fewer samples changes nothing (fix: pass --corpus with --corpus-name and " +
          "--corpus-provenance, or drop --draft-from)",
      );
    }
    return undefined;
  }
  if (flags.corpusName === undefined || flags.corpusName.trim().length === 0) {
    throw new OperatorError(
      "--corpus requires an explicit non-empty --corpus-name; drafting never invents corpus identity",
    );
  }
  if (flags.corpusProvenance !== "real" && flags.corpusProvenance !== "synthetic") {
    throw new OperatorError(
      "--corpus requires --corpus-provenance real or synthetic; drafting never guesses provenance",
    );
  }
  if (flags.out !== undefined) {
    const output = resolve(cwd, flags.out);
    const corpus = resolve(cwd, flags.corpus);
    const outputWithinCorpus = relative(corpus, output);
    const corpusWithinOutput = relative(output, corpus);
    const contained = (path: string): boolean =>
      path.length === 0 || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
    if (contained(outputWithinCorpus) || contained(corpusWithinOutput)) {
      throw new OperatorError(
        "--out and --corpus must not overlap — the schema file and corpus directory are distinct " +
          "new destinations (fix: choose separate paths)",
      );
    }
  }
  return { name: flags.corpusName, provenance: flags.corpusProvenance };
}

/**
 * Does the drafted OpenAPI document declare collection groups — top-level
 * array properties? That is the shape the per-row strategy exists for, so
 * the eval handoff names it exactly when the draft has it.
 */
const draftsCollectionGroups = (document: unknown): boolean => {
  const properties =
    (document as { properties?: Record<string, { type?: string }> | undefined })?.properties ?? {};
  return Object.values(properties).some((property) => property?.type === "array");
};

function handoffText(flags: SchemaInitFlags, hasCollectionGroups: boolean): string {
  const schema = flags.out === undefined ? "<saved-schema.json>" : flags.out;
  const corpus = flags.corpus ?? "<corpus-dir>";
  const lines = [
    "draft review: this is an evidence-linked starting point, not a completeness claim; inspect every declaration before use.",
    `inspect handoff: save the drafted schema if needed, then run ribo schema inspect ${schema}.`,
    `plan handoff: after review, run ribo schema plan ${schema} --backend <name> --model <id>.`,
    `corpus-text handoff: after scaffolding, inspect the exact case text with ribo corpus text ${corpus}.`,
    // ADR 0049: expected answers are proposed and then confirmed by a
    // reviewer before anything scores them; prompt instructions are a
    // separate subject and stay the author's own line.
    `expected-answers handoff: case expected maps are empty and defaults are omitted; draft them ` +
      `with ribo corpus propose ${corpus} --backend <name> --model <id> — prefer a proposer that ` +
      `is not the model you will score — then review every pending proposal with ribo corpus review ${corpus}.`,
    "prompt-instructions handoff: prompt instructions are empty and are the author's to write, in " +
      "the manifest; the expected-answers handoff does not write them.",
    // The strategy the handoff names follows the draft's own shape: a draft
    // with collection groups is the per-row shape — the rows of several lists
    // must not mix — and a flat draft needs no inventory.
    `eval handoff: once every proposal is reviewed, run ribo eval --corpus ${corpus} --backend <name> --model <id> --strategy ${
      hasCollectionGroups
        ? "per-row — per-row inventories every list's rows first, then fills each list batched"
        : "single-shot"
    } — eval judges confirmed expectations only.`,
  ];
  return `${lines.map((line) => `${COMMAND}: ${line}`).join("\n")}\n`;
}

/** Run schema drafting with transcription, spend, backend and output dependencies injectable. */
export async function runSchemaInitCommand(
  sources: readonly string[],
  flags: SchemaInitFlags,
  dependencies: SchemaInitRunDependencies = {},
): Promise<SchemaInitRunResult> {
  const cwd = dependencies.cwd ?? process.cwd();
  const stdout = dependencies.stdout ?? process.stdout;
  const stderr = dependencies.stderr ?? process.stderr;
  const corpusMetadata = validateFlags(flags, cwd);

  if (flags.out !== undefined) {
    await assertOperatorOutputIsNew(flags.out, {
      cwd,
      ...(dependencies.outputFs === undefined ? {} : { fs: dependencies.outputFs }),
    });
  }
  if (flags.corpus !== undefined) {
    await assertOperatorOutputIsNew(flags.corpus, {
      cwd,
      ...(dependencies.directoryFs === undefined ? {} : { fs: dependencies.directoryFs }),
    });
  }
  // A missing parent would fail only at publication, after the model calls were paid for.
  if (flags.out !== undefined) {
    await assertOperatorOutputParentExists(flags.out, {
      cwd,
      ...(dependencies.outputFs === undefined ? {} : { fs: dependencies.outputFs }),
    });
  }
  if (flags.corpus !== undefined) {
    await assertOperatorOutputParentExists(flags.corpus, {
      cwd,
      ...(dependencies.directoryFs === undefined ? {} : { fs: dependencies.directoryFs }),
    });
  }

  const loadSamples = dependencies.loadSamples ?? loadSchemaInitSamples;
  // A bare PDF is a direct file with a .pdf extension; only those get a stamped
  // capture block, so the flag is refused when nothing would carry it.
  const barePdfSources = sources.filter((source) => {
    const resolved = resolve(cwd, source);
    try {
      return statSync(resolved).isFile() && extname(resolved).toLowerCase() === ".pdf";
    } catch {
      return false;
    }
  });
  if (flags.capturedAt !== undefined && barePdfSources.length === 0) {
    throw new OperatorError(
      "--captured-at stamps bare PDFs' capture blocks, and no sample is a bare PDF (fix: pass a " +
        "bare PDF, or drop --captured-at — a case folder's declared capture block is never touched)",
    );
  }
  // The command clock, read once per run: every bare PDF in this run shares it.
  const capturedAt = flags.capturedAt ?? (dependencies.clock ?? (() => new Date()))().toISOString();
  const samples = await loadSamples(sources, { capturedAt });
  indexSchemaInitSamples(samples);
  // Drafting is a subset decision, but every sample has already loaded and
  // transcribed here: an unreadable non-drafting sample refuses before spend.
  const draftSamples = selectDraftSamples(samples, flags.draftFrom);
  // One stderr line per plain-folder sample: the order it loaded in is the
  // draft's evidence order, and the scaffolded case.json is where to change it.
  for (const sample of samples) {
    if (sample.orderInferred === true) {
      writeDiagnostic(
        stderr,
        `plain folder "${sample.name}" loads its inputs in byte-wise file-name order: ` +
          `${sample.inputs.map((input) => input.file).join(", ")} — to change the order, edit ` +
          '"inputs" in the scaffolded case.json',
      );
    }
  }
  // Build the scaffold's entries once with placeholder schema bytes, so every
  // name, capture and manifest refusal happens before any spend.
  if (corpusMetadata !== undefined) schemaInitCorpusEntries("", samples, corpusMetadata);
  if (corpusMetadata !== undefined && barePdfSources.length > 0) {
    const files = barePdfSources
      .map((source) => `${basename(resolve(cwd, source))} (bare PDF)`)
      .join(", ");
    writeDiagnostic(
      stderr,
      `stamped ${files} with capturedAt ${capturedAt} — ${
        flags.capturedAt === undefined
          ? "the run instant, overridable with --captured-at"
          : "from --captured-at"
      }`,
    );
  }
  // One shared base request is priced and sent: the loaded total is stated in
  // it, so an all-samples draft and a --draft-from subset each say their scope.
  const base = initialSchemaInitPrompt(draftSamples, flags.model, samples.length);
  const completionTokens = flags.responseCap ?? DEFAULT_COMPLETION_TOKENS;
  const maxRetries = flags.maxRetries ?? SCHEMA_INIT_MAX_RETRIES_DEFAULT;
  const estimateSpend = dependencies.estimateSpend ?? estimateFixedCallSpend;
  // Transport failures and non-conforming replies share the one `--max-retries`
  // budget per call, so the shape layer prices as one: the bound is the
  // semantic bound over `1 + maxRetries` attempts, never their product.
  const estimate = estimateSpend({
    backend: flags.backend,
    model: flags.model,
    budget: {
      initialCalls: 1,
      semanticRepairs: SCHEMA_INIT_REPAIRS,
      transportRetries: maxRetries,
    },
    promptChars: requestChars(base),
    promptGrowthCharsPerAttempt: repairGrowthChars(base, completionTokens),
    completionTokensPerCall: completionTokens,
  });
  // A CLI backend has no endpoint at all — the env's base URL says nothing
  // about where its call goes — so the statement is openai-compatible only.
  const localEndpoint =
    !isOperatorCliBackend(flags.backend) && localEndpointLoopback(dependencies.env);
  writeDiagnostic(
    stderr,
    formatFixedCallSpend(estimate, colorsFor(stderr), localEndpoint).join("\n"),
  );

  const confirmation =
    dependencies.confirmation === null
      ? undefined
      : (dependencies.confirmation ??
        terminalConfirmation({
          input: dependencies.stdin ?? process.stdin,
          output: stderr,
        }));
  const enforceCeiling = dependencies.enforceCeiling ?? enforceOperatorSpendCeiling;
  await enforceCeiling({
    estimate,
    maxSpendUsd: flags.maxSpend ?? DEFAULT_MAX_SPEND_USD,
    yes: flags.yes === true,
    ...(confirmation === undefined ? {} : { confirmation }),
    // Drafting from more than one sample can shrink; --draft-from needs --corpus.
    ...(draftSamples.length > 1
      ? {
          cheaperFix:
            corpusMetadata === undefined
              ? "scaffold every sample with --corpus and draft from a few with --draft-from"
              : "draft from fewer samples with --draft-from",
        }
      : {}),
  });

  const prepare = dependencies.prepareBackend ?? prepareOperatorBackend;
  // Every rejected reply — CLI shape attempts and semantic repairs alike — is held here and
  // written only when the run fails, so a real trial's cause can be read after the fact.
  const rejectedReplies = new RejectedReplyLog();
  const onRejectedReply = (reply: string): void => rejectedReplies.record(reply);
  // Every actual transport call counts as one attempt: the exhaustion message
  // reports what was tried, not the priced bound. A CLI's shape invocations
  // are that count, reported per call through the shape verdict.
  let attempts = 0;
  const prepared = await prepare({
    backend: flags.backend,
    requiredCalls: 1,
    cwd,
    ...(dependencies.env === undefined ? {} : { env: dependencies.env }),
    ...(flags.timeout === undefined ? {} : { timeoutMs: flags.timeout * 1000 }),
    maxAttempts: maxRetries + 1,
    ...(isOperatorCliBackend(flags.backend)
      ? {
          onShapeResult: (result: CliShapeResult): void => {
            attempts += result.attempts;
          },
          onRejectedReply,
        }
      : {}),
  });
  if (prepared === undefined) {
    throw new OperatorError("the schema-init backend returned no chat client for required work");
  }
  // Every request carries the reply cap the estimate priced, wherever the transport can carry one.
  const capsReplies =
    !isOperatorCliBackend(flags.backend) ||
    cliBackendSupportsMaxTokens(cliBackendNameFor(flags.backend));
  // cliChat's shape loop owns the CLI's whole shared budget inside one call,
  // so it takes no transport retry wrapper; HTTP keeps its transport retries
  // and counts each complete call as one attempt.
  const chat: ChatClient = isOperatorCliBackend(flags.backend)
    ? prepared
    : withCallPolicy(
        {
          complete: (request, callOptions) => {
            attempts += 1;
            return prepared.complete(request, callOptions);
          },
        },
        capsReplies ? completionTokens : undefined,
        maxRetries,
        dependencies.retryDelay,
      );
  const draftSchema = dependencies.draftSchema ?? initSchema;
  let draft: SchemaInitDraft;
  try {
    draft = await draftSchema(draftSamples, {
      chat,
      model: flags.model,
      loadedTotal: samples.length,
      onRejectedReply,
      ...(dependencies.clock === undefined ? {} : { clock: dependencies.clock }),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // Only a failure that actually received replies leaves diagnostics; the
    // message names their location so the cause can be read after the fact.
    const rejectionsDirectory = rejectedReplies.flush(
      flags.out === undefined ? undefined : resolve(cwd, flags.out),
    );
    const savedReplies =
      rejectionsDirectory === ""
        ? ""
        : ` Every rejected reply was saved verbatim under ${rejectionsDirectory}.`;
    // A large draft input is the likeliest cause of a stubbornly
    // non-conforming reply, so exhaustion says so when it is the case.
    const largeDraft =
      draftSamples.length > 1
        ? ` The draft read ${draftSamples.length} samples — a large draft input is harder to ` +
          "conform (fix: draft from fewer samples with --draft-from)."
        : "";
    throw new OperatorError(
      `no schema-conforming draft after ${attempts} attempt(s) — the last problem: ${detail}.` +
        savedReplies +
        largeDraft,
    );
  }
  // One success line distinguishes a clean draft from one that only just
  // recovered: the attempts actually made and the replies rejected on the way.
  const rejectedCount = rejectedReplies.count;
  writeDiagnostic(
    stderr,
    rejectedCount === 0 && attempts === 1
      ? "the draft conformed on the first attempt"
      : `the draft conformed after ${attempts} attempt(s) with ${rejectedCount} rejected repl${rejectedCount === 1 ? "y" : "ies"} — rejected replies are saved only when the run fails`,
  );

  const artifact = serializeSchemaInitDocument(draft.document);

  let corpusOutput: OperatorDirectoryOutputResult | undefined;
  if (flags.corpus !== undefined && corpusMetadata !== undefined) {
    corpusOutput = await writeSchemaInitCorpus(
      flags.corpus,
      artifact,
      samples,
      corpusMetadata,
      {
        cwd,
        stderr,
        ...(dependencies.directoryFs === undefined ? {} : { fs: dependencies.directoryFs }),
      },
      draft.proposal,
    );
  }
  let output: Awaited<ReturnType<typeof writeOperatorOutput>>;
  try {
    output = await writeOperatorOutput(
      {
        kind: "create",
        artifact,
        ...(flags.out === undefined ? {} : { out: flags.out }),
        review: handoffText(flags, draftsCollectionGroups(draft.document)),
      },
      {
        cwd,
        stdout,
        stderr,
        ...(dependencies.outputFs === undefined ? {} : { fs: dependencies.outputFs }),
      },
    );
  } catch (error) {
    if (corpusOutput === undefined) throw error;
    // The corpus was published by one rename into a path that did not exist, so
    // this command owns all of it; removing it keeps the two outputs all-or-nothing.
    await (dependencies.directoryFs ?? defaultOperatorDirectoryFileSystem).rm(corpusOutput.path);
    throw new OperatorError(
      `${error instanceof Error ? error.message : String(error)}; the corpus directory ` +
        `"${corpusOutput.path}" was removed so no partial scaffold remains`,
    );
  }
  return {
    draft,
    estimate,
    output,
    ...(corpusOutput === undefined ? {} : { corpusOutput }),
  };
}

const help = [
  "Exit codes:",
  "  0  the schema was drafted and every selected output reached its new destination",
  "  2  the command could not run: usage, input, transcription, backend, model, spend or output refused the run",
  "",
  "Inputs and output:",
  "  Each sample is a direct text file or bare PDF, a plain folder of input files, or an existing",
  "  case folder with any number of declared inputs. A bare PDF is measured for its page count and",
  "  stamped capturedAt — the run instant, or --captured-at; no file date or PDF metadata date is",
  "  ever read. A plain folder without case.json loads as one sample named after the directory:",
  "  its .pdf, .txt and .md files in byte-wise file-name order, dotfiles skipped, any other",
  "  extension refused by name; one stderr line states the order, and 'inputs' in the scaffolded",
  "  case.json is where to change it. A case folder's declared capture block is kept untouched.",
  "  Without --out, stdout is the complete OpenAPI schema alone. Spend and handoffs use stderr.",
  "  --out and --corpus name distinct new destinations; neither ever overwrites an existing path.",
  "  --corpus requires explicit --corpus-name and --corpus-provenance. Cases keep every declared",
  "  input in order; expected maps and instructions stay empty, and no defaults or provenance are",
  "  invented — the handoff then names corpus propose and corpus review for the expected answers,",
  "  and leaves prompt instructions to the author.",
  "  Draft the corpus, not every sample: repeatable --draft-from <sample> names the samples the",
  "  draft reads, by loaded sample name (a bare file's basename without extension, a case folder's",
  "  case id, a plain folder's directory name), matched exactly as passed. The prompt, spend",
  "  estimate and evidence validation cover only those samples; every passed sample still loads,",
  "  transcribes and scaffolds as a case. Requires --corpus; a name matching no sample is refused",
  "  before any spend, as is --draft-from without --corpus.",
  "  A failed call is retried within one shared per-call budget, --max-retries (default 2;",
  "  0 removes the retry multiplier): a transport failure, or a non-conforming reply on a CLI",
  "  backend, draws an attempt from that budget — the shape attempts and the transport retries",
  "  never multiply. A run whose every attempt fails exits 2 saying how many attempts were made",
  "  and naming the last problems — with a large draft input, it suggests fewer --draft-from",
  "  samples. That failure also saves every rejected reply verbatim — the CLI shape attempts and",
  "  the semantic repairs alike — beside --out, or in a temp directory when there is none, and",
  "  the message names where; nothing is written when the draft succeeds, and no credential or",
  "  environment value is ever included.",
  "",
  "Examples:",
  "  ribo schema init ./notes.txt ./spoken-case --backend openai-compatible --model gpt-4o",
  "  ribo schema init ./notes.txt --backend claude-cli --model claude-haiku-5-5 --out ./schema.json",
  "  ribo schema init ./intake-form.pdf ./notes.txt --backend openai-compatible --model gpt-4o --captured-at 2026-06-01T09:00:00Z",
  "  ribo schema init ./notes.txt --backend openai-compatible --model gpt-4o --corpus ./draft-corpus --corpus-name workshop --corpus-provenance real",
  "  ribo schema init ./case-a ./case-b ./case-c --backend claude-cli --model claude-haiku-5-5 --corpus ./corpus --corpus-name workshop --corpus-provenance real --draft-from case-a --draft-from case-b",
  "",
  "Docs: node_modules/@azx/ribo-cli/docs/cli/planning.md — authoring a schema and reviewing its plan " +
    "(online: https://ribo-docs.azx.helix.azxlabs.io/cli/planning.html).",
].join("\n");

/** Register the thin Commander shell; the runner owns all testable behavior. */
export function registerSchemaInitCommand(schema: Command): Command {
  const command = schema
    .command("init")
    .description("Draft an evidence-linked OpenAPI schema and optionally scaffold a corpus")
    .argument("<samples...>", "direct text files, plain folders or existing case folders")
    .addOption(
      new Option("--backend <name>", "the drafting transport")
        .choices([...OPERATOR_BACKENDS])
        .makeOptionMandatory(),
    )
    .addOption(
      new Option("--model <id>", "the model id every drafting call carries").makeOptionMandatory(),
    )
    .option("--out <file>", "write the schema to a distinct new file instead of stdout")
    .option("--corpus <dir>", "also create an all-or-nothing corpus scaffold at a new directory")
    .option("--corpus-name <name>", "the explicit corpus manifest name; required with --corpus")
    .option(
      "--draft-from <sample>",
      "draft from only the named samples (repeatable; every passed sample still loads and " +
        "scaffolds; requires --corpus)",
      collectDraftFrom,
      [],
    )
    .option(
      "--captured-at <iso>",
      "the capture instant stamped onto bare PDFs (default: the run instant)",
      parseCapturedAt,
    )
    .addOption(
      new Option("--corpus-provenance <kind>", "the declared corpus provenance")
        .choices(["real", "synthetic"])
        .makeOptionMandatory(false),
    )
    .option("--response-cap <n>", "cap generated tokens per HTTP call", parseResponseCap)
    .option("--timeout <seconds>", "per-call timeout for a CLI backend, in seconds", parseTimeout)
    .option(
      "--max-retries <n>",
      `the shared per-call retry budget — a CLI backend's shape attempts and the transport ` +
        `retries draw on one budget (default: ${SCHEMA_INIT_MAX_RETRIES_DEFAULT}; 0 removes the ` +
        "retry multiplier)",
      parseMaxRetries,
    )
    .option(
      "--max-spend <usd>",
      `ceiling on the estimated spend (default: USD ${DEFAULT_MAX_SPEND_USD.toFixed(2)})`,
      parseSpend,
    )
    .option("--yes", "proceed even when the estimate is above the ceiling")
    .addHelpText("after", help)
    .showHelpAfterError(`run '${COMMAND} --help' for the command's flags and exit codes.`)
    .configureOutput({ writeErr: (text) => writeDiagnostic(process.stderr, text) });

  command.action(async (samples: readonly string[], flags: SchemaInitFlags) => {
    try {
      await runSchemaInitCommand(samples, flags);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeDiagnostic(process.stderr, colorsFor(process.stderr).red(message));
      process.exit(2);
    }
  });
  return command;
}
