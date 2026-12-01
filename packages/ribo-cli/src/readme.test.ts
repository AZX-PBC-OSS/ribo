import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { MAX_RETRIES_DEFAULT } from "./inspect/calls.js";

/**
 * @file The package README's load-bearing claims, pinned: the `npx ribo`
 * name-collision warning that names this package, the invocation paths the
 * warning recommends, and the docs links the README ends its sections with.
 * The README ships in the packed tarball (the pack-readme suite pins that),
 * so what it says is what an installed user gets.
 *
 * The schema doc's own claims are pinned here too: the shipped page is what
 * an installed user reads about the report contract, so the v4 threshold
 * rules live in the same suite as the README that links it.
 */

const README = readFileSync(fileURLToPath(new URL("../README.md", import.meta.url)), "utf8");
const SCHEMA_DOC = readFileSync(
  fileURLToPath(new URL("../../../docs/cli/schema.md", import.meta.url)),
  "utf8",
);
const SPEND_DOC = readFileSync(
  fileURLToPath(new URL("../../../docs/cli/spend.md", import.meta.url)),
  "utf8",
);
const INDEX_DOC = readFileSync(
  fileURLToPath(new URL("../../../docs/cli/index.md", import.meta.url)),
  "utf8",
);
const PLANNING_DOC = readFileSync(
  fileURLToPath(new URL("../../../docs/cli/planning.md", import.meta.url)),
  "utf8",
);
const CORPUS_DOC = readFileSync(
  fileURLToPath(new URL("../../../docs/cli/corpus.md", import.meta.url)),
  "utf8",
);
const SCORING_DOC = readFileSync(
  fileURLToPath(new URL("../../../docs/cli/scoring.md", import.meta.url)),
  "utf8",
);

/** The three decision-guide sections' anchors, as the docs site links them. */
const NEW_SECTIONS = [
  "/cli/planning#when-a-plan-is-worth-trying",
  "/cli/corpus#when-a-case-s-inputs-disagree",
  "/cli/scoring#comparing-across-a-corpus-edit",
] as const;

test("the README warns that `npx ribo` resolves an unrelated package, and names @azx/ribo-cli", () => {
  expect(README).toContain("npx ribo");
  expect(README).toMatch(/npx ribo[^\n]*\bunrelated\b|`npx ribo`[^\n]*\bunrelated\b/i);
  expect(README).toContain("@azx/ribo-cli");
});

test("the README names the three invocation paths the warning recommends", () => {
  expect(README).toContain("npx @azx-pbc/ribo-cli");
  expect(README).toContain("pnpm exec ribo");
  expect(README).toContain("./node_modules/.bin/ribo");
});

test("the README installs under the published @azx-pbc scope and notes the source still reads @azx/", () => {
  // The install command uses the published scope, not the in-repo name.
  expect(README).toContain("pnpm add -D @azx-pbc/ribo-cli");
  // The pack-it-yourself fallback names the same published scope.
  expect(README).toMatch(/does not carry the `@azx-pbc` scope/u);
  // One sentence reconciles the two names: the source and import paths stay
  // @azx/ until the scope rename.
  expect(README).toMatch(/import paths still (read|use) `@azx\//u);
  expect(README).toMatch(/until the scope rename/u);
});

test("the README covers every command and links each docs page by its published URL path", () => {
  for (const command of ["schema inspect", "corpus text", "eval", "compare"]) {
    expect(README).toContain(`ribo ${command}`);
  }
  for (const page of ["index", "schema", "planning", "corpus", "scoring", "spend"]) {
    expect(README).toContain(`https://ribo-docs.azx.helix.azxlabs.io/cli/${page}.html`);
  }
});

test("the README walks the committed example corpus the package ships", () => {
  expect(README).toContain("examples/basic-corpus");
});

test("the README covers the authoring commands schema init and schema plan", () => {
  expect(README).toContain("ribo schema init");
  expect(README).toContain("ribo schema plan");
});

test("the README documents the planned strategy, its --plan flag, and both refusal directions", () => {
  expect(README).toContain("planned");
  expect(README).toContain("--plan");
  expect(README).toMatch(/planned without `--plan`/u);
  expect(README).toMatch(/`--plan` without a planned rung/u);
});

test("the README documents plan staleness and the --update fix", () => {
  expect(README).toMatch(/\bstale\b/u);
  expect(README).toContain("--update");
});

test("the README documents both update output forms, never in-place mutation", () => {
  expect(README).toMatch(/complete (JSON artifact|artifact) on stdout/u);
  expect(README).toMatch(/--out[^\n]*distinct new file/u);
  expect(README).toMatch(/never modifies the stored input plan/u);
});

test("the README documents additive record-v1 planned identity and old-reader behavior", () => {
  expect(README).toContain("settings.planFingerprint");
  expect(README).toMatch(/optional[^\n]*record|record[^\n]*optional/u);
  expect(README).toMatch(/old(er)? v1 records/u);
  expect(README).toMatch(/old(er)? (strict )?readers? refuse/u);
});

test("the README states the selected-layout threshold rule and the shared depth", () => {
  expect(README).toMatch(/rule-based[^\n]*without a plan|without a plan[^\n]*rule-based/u);
  expect(README).toMatch(/planned packed call/u);
  expect(README).toMatch(/depth[^\n]*shared|shared[^\n]*depth/u);
});

test("the README pins inspect's 0/1/2 exits with exit 1 keeping the report on stdout", () => {
  expect(README).toMatch(/1\*\* — [^\n]*threshold[^\n]*breached/u);
  expect(README).toMatch(
    /exit 1[^\n]*full report is still on stdout|full report is still on stdout/u,
  );
  expect(README).toMatch(/exit 2[^\n]*stdout (stays |is )?empty|stdout empty/u);
});

test("the README's production path parses the plan in core and builds plannedExtractor, not a CLI import", () => {
  expect(README).toContain("plannedExtractor");
  expect(README).toMatch(/import\s*[{][^}]*plannedExtractor[^}]*[}]\s*from\s*"@azx\/ribo-core"/u);
  expect(README).toContain("parseSchemaPlan");
});

test("the README links the shipped planning page and the example plan", () => {
  expect(README).toContain("(docs/cli/planning.md");
  expect(README).toContain("(examples/basic-corpus/plan.json");
});

test("the schema doc carries the report-v4 no-plan compatibility note", () => {
  expect(SCHEMA_DOC).toMatch(/contractVersion[^\n]*\b4\b|v4/u);
  expect(SCHEMA_DOC).toMatch(/without `--plan`/u);
  expect(SCHEMA_DOC).toMatch(/rule-based/u);
});

test("the schema doc requires a layout on every threshold row, with depth shared", () => {
  expect(SCHEMA_DOC).toMatch(/layout/u);
  expect(SCHEMA_DOC).toMatch(/depth[^\n]*`shared`|`shared`[^\n]*depth/u);
  expect(SCHEMA_DOC).toMatch(/pieceChars|piece-character/u);
  expect(SCHEMA_DOC).toMatch(/`rule-based` or `planned`/u);
});

test("the schema doc pins the one-based size-split call label", () => {
  expect(SCHEMA_DOC).toContain("call <i> of <n>");
  expect(SCHEMA_DOC).toMatch(/one-based/u);
});

test("the spend doc names --max-retries, and its stated default is the call model's", () => {
  expect(SPEND_DOC).toContain("--max-retries");
  const stated = /`--max-retries` \(default: (\d+)\)/.exec(SPEND_DOC)?.[1];
  expect(stated).toBeDefined();
  expect(Number(stated)).toBe(MAX_RETRIES_DEFAULT);
});

test("the CLI docs describe propose retries and per-invocation spend ceilings", () => {
  // corpus.md names the flag for propose, with the zero-retry lever.
  expect(CORPUS_DOC).toContain("--max-retries");
  expect(CORPUS_DOC).toContain("`--max-retries 0`");
  expect(CORPUS_DOC).toMatch(/removes the\s+retry multiplier/u);
  // spend.md states where propose's retry multiplier comes from and that the
  // ceiling is per invocation, so a multi-command budget is the sum of the
  // printed bounds.
  expect(SPEND_DOC).toMatch(/transport retries from `--max-retries`[^.]*default: 2/u);
  expect(SPEND_DOC).toMatch(/ceiling is \*\*per invocation\*\*/u);
  expect(SPEND_DOC).toMatch(/sum of (their|the) printed bounds/u);
});

test("the schema doc distinguishes unbuildable-plan exit 2 with no report from a judged-breach exit 1", () => {
  expect(SCHEMA_DOC).toMatch(/exit 2[^.\n]*no report|no report[^.\n]*exit 2/u);
  expect(SCHEMA_DOC).toMatch(/whether or not `--max-piece-chars`/u);
  expect(SCHEMA_DOC).toMatch(
    /exit 1[^\n]*report is still on stdout|report is still on stdout[^\n]*exit 1/u,
  );
});

test("the README and CLI strategy, inspect, and spend docs explain per-row behavior, selection, and cost", () => {
  // The README lists per-row among the strategy ids and says what it does,
  // when to pick it, and what it costs.
  expect(README).toContain("`per-row`");
  expect(README).toMatch(/per-row` inventories every collection's rows first/u);
  expect(README).toMatch(/one inventory call plus one call per split piece/u);
  // The scoring doc's per-row section: behavior, selection, cost.
  expect(SCORING_DOC).toContain("## The per-row arm");
  expect(SCORING_DOC).toMatch(/must not mix/u);
  expect(SCORING_DOC).toMatch(/one inventory call plus one call per split/u);
  // The inspect doc names the per-row count beside the other strategies'.
  expect(SCHEMA_DOC).toContain("per-group / per-row");
  expect(SCHEMA_DOC).toMatch(/one whole-schema inventory call plus one call per/u);
  // The spend doc names the per-row arm's inventory and its retry treatment.
  expect(SPEND_DOC).toMatch(/per-row arm adds \*\*one inventory call for the whole schema/u);
});

test("the CLI overview and package README lead with authoring and link all new decision sections", () => {
  // The stale link text is gone: multi-input cases retired the one-input-file rule.
  expect(INDEX_DOC).not.toContain("one-input-file rule");
  // The authoring path comes first; the hand-written walkthrough is second.
  const authoring = INDEX_DOC.indexOf("The authoring path");
  const handWritten = INDEX_DOC.indexOf("## From documents to scores");
  expect(authoring).toBeGreaterThan(-1);
  expect(handWritten).toBeGreaterThan(-1);
  expect(authoring).toBeLessThan(handWritten);
  // The start-here list opens the authoring path, in both the overview and the README.
  expect(INDEX_DOC).toContain("bare PDF");
  expect(INDEX_DOC).toContain("--draft-from");
  expect(README).toContain("ribo schema init");
  expect(README).toContain("--draft-from");
  // Both link every new decision-guide section — the site page by its URL
  // path, the README by its relative docs/cli/<page>.md#anchor link.
  for (const anchor of NEW_SECTIONS) {
    expect(INDEX_DOC).toContain(anchor);
    expect(README).toContain(anchor.replace(/^\/cli\//u, "docs/cli/").replace("#", ".md#"));
  }
});

test("the authoring docs lead expected answers through propose and review while instructions stay author-written", () => {
  // Both entry documents name the two commands, propose before review.
  for (const doc of [README, INDEX_DOC]) {
    expect(doc).toContain("ribo corpus propose");
    expect(doc).toContain("ribo corpus review");
    expect(doc.indexOf("ribo corpus propose")).toBeLessThan(doc.indexOf("ribo corpus review"));
  }
  // The review-before-scoring rule: a pending proposal is never judged.
  expect(README).toMatch(/pending proposal is never judged/u);
  expect(INDEX_DOC).toMatch(/pending proposal is never judged/u);
  // The separate instruction-authoring responsibility: the proposal pass
  // never writes prompt instructions, and the docs never blur the two.
  expect(README).toMatch(/prompt instructions are yours to write/u);
  expect(INDEX_DOC).toMatch(/Prompt instructions stay the author's to write/u);
  expect(PLANNING_DOC).toMatch(/confirmed by the author before it is scored/u);
  expect(CORPUS_DOC).toMatch(/confirmed by the author before it is scored/u);
  // The scaffold-passage wording that made hand-authoring the only path is gone.
  expect(PLANNING_DOC).not.toMatch(/expectations are the author's judgement, not the model's/u);
  expect(CORPUS_DOC).not.toMatch(/expectations are the author's judgement, not the model's/u);
  // Fit-driven revision is allowed; an unjudgeable leaf is rejected, not cut.
  expect(INDEX_DOC).toMatch(/stays\s+unmentioned/u);
});

test("the authoring docs permit fit-driven draft revision without cost-driven leaf removal", () => {
  // The old keep-whole line read as "never edit the draft" and kept an
  // overfit schema; it is gone from the docs site and the package README.
  const shippedPages = [
    "index.md",
    "planning.md",
    "schema.md",
    "corpus.md",
    "scoring.md",
    "spend.md",
  ].map((page) =>
    readFileSync(fileURLToPath(new URL(`../../../docs/cli/${page}`, import.meta.url)), "utf8"),
  );
  for (const doc of [...shippedPages, README]) {
    expect(doc).not.toMatch(/Keep the drafted schema whole/u);
  }
  // Cost is never a reason to drop a leaf.
  expect(INDEX_DOC).toMatch(/Do not drop a leaf because it is expensive to label/u);
  expect(README).toMatch(/Do not drop a leaf because it is expensive to label/u);
  // A poor fit is a reason to revise: merge, remove, rename, re-propose.
  expect(INDEX_DOC).toMatch(/revise a draft that does not fit[\s\S]*?ribo corpus propose` again/u);
  expect(README).toMatch(/revise a draft that does not fit[\s\S]*?ribo corpus propose` again/u);
  // And drafting should sample the range, not just the fullest documents.
  expect(INDEX_DOC).toMatch(/varied\s+set\s+of\s+samples/u);
  expect(README).toMatch(/varied\s+set\s+of\s+samples/u);
});

test("the plan-worth-trying body states its triggers, single-shot caveat, cost and no accuracy claim", () => {
  // The three conditions under which a plan is worth measuring. Prettier
  // wraps prose at its own width, so every phrase matches across line breaks.
  expect(PLANNING_DOC).toMatch(
    /per-group\s+shape[^.]*group cut into parts|group\s+cut\s+into\s+parts/u,
  );
  expect(PLANNING_DOC).toMatch(/leaves\s+answered\s+from\s+the\s+same\s+passage/u);
  expect(PLANNING_DOC).toMatch(/same\s+passage[^.]*different\s+groups|different\s+groups/u);
  expect(PLANNING_DOC).toMatch(/errors\s+cluster\s+in\s+a\s+split\s+group/u);
  // Unlikely to matter for a single-shot schema.
  expect(PLANNING_DOC).toMatch(
    /single-shot[^.]*unlikely to matter|unlikely\s+to\s+matter[^.]*single-shot/u,
  );
  // The cost of finding out: one authoring call under its own estimate.
  expect(PLANNING_DOC).toMatch(/one\s+authoring\s+call\s+under\s+its\s+own/u);
});

test("the input-disagreement body states alternatives, authoritative marker guidance, two leaves and no silent omission", () => {
  // Option one: alternatives on the asserted entry.
  expect(CORPUS_DOC).toMatch(/alternatives/u);
  // Option two: name the authoritative input by marker id, with value and span.
  expect(CORPUS_DOC).toMatch(/authoritative\s+input/u);
  expect(CORPUS_DOC).toMatch(/marker\s+id/u);
  expect(CORPUS_DOC).toMatch(/asserted\s+value|asserting\s+the\s+value|the\s+asserted\s+value/u);
  expect(CORPUS_DOC).toMatch(/sourceSpan/u);
  // Option three: two leaves.
  expect(CORPUS_DOC).toMatch(/two\s+leaves/u);
  // And the warning: silence is not an option.
  expect(CORPUS_DOC).toMatch(/not\s+leave\s+the\s+leaf\s+silently\s+unmentioned/u);
});

test("the corpus-edit body states exact fingerprint coverage, exclusions and compare recovery", () => {
  // What the corpus fingerprint covers, exactly.
  expect(SCORING_DOC).toMatch(/each\s+case's\s+id/u);
  expect(SCORING_DOC).toMatch(/inputs\s+in\s+order/u);
  expect(SCORING_DOC).toMatch(/file\s+name,[\s\S]*?kind,[\s\S]*?bytes/u);
  expect(SCORING_DOC).toMatch(/expected\s+entries/u);
  expect(SCORING_DOC).toMatch(/defaults/u);
  expect(SCORING_DOC).toMatch(/markCaptures/u);
  // Changing any covered item refuses the pair without the override.
  expect(SCORING_DOC).toMatch(/refused\s+without\s+`--allow-corpus-mismatch`/u);
  // What it does not cover.
  expect(SCORING_DOC).toMatch(/capturedAt/u);
  expect(SCORING_DOC).toMatch(/pageCount/u);
  expect(SCORING_DOC).toMatch(/schema\s+document|the\s+schema/u);
  expect(SCORING_DOC).toMatch(/instructions/u);
  expect(SCORING_DOC).toMatch(/reformatting/u);
  // Recovery: the clean fix, the override's meaning, and the mixing warning.
  expect(SCORING_DOC).toMatch(/re-run\s+the\s+baseline/u);
  expect(SCORING_DOC).toMatch(/compares\s+what/u);
  expect(SCORING_DOC).toMatch(/records\s+the\s+override/u);
  expect(SCORING_DOC).toMatch(/mixes\s+the\s+edit\s+with\s+the\s+run/u);
});

test("no new section claims that a plan improves accuracy", () => {
  expect(INDEX_DOC).not.toMatch(/improves accuracy/u);
  expect(CORPUS_DOC).not.toMatch(/improves accuracy/u);
  expect(SCORING_DOC).not.toMatch(/improves accuracy/u);
  // Planning's one mention is the disclaimer itself, kept verbatim.
  expect(PLANNING_DOC.match(/improves accuracy/g)).toHaveLength(1);
  expect(PLANNING_DOC).toMatch(/No claim is made here[^.]*plan improves accuracy/u);
});

test("schema docs explain call-count reasons and explicit single-shot eval behavior", () => {
  // The old explanation was wrong for single-shot: a flat schema is not why
  // the single-shot count is unavailable — the per-group shape's exclusions
  // are. The doc names the union cap as one of those causes and states that
  // an explicit single-shot eval run still sends one call per attempt.
  expect(SCHEMA_DOC).not.toContain("a flat schema has no per-group bound");
  expect(SCHEMA_DOC).toMatch(/nullable unions over the cap/u);
  expect(SCHEMA_DOC).toContain("--max-nullable-unions-per-group");
  expect(SCHEMA_DOC).toMatch(/ribo eval --strategy single-shot[^.]*still sends one call/u);
});

test("the CLI docs pin the local-endpoint setup, JSON-schema support, servers and stub-only testing", () => {
  // The overview carries the Local endpoint section.
  expect(INDEX_DOC).toContain("## Local endpoint");
  // Setup: the base URL variable, the loopback hosts, and the keyless rule.
  expect(INDEX_DOC).toContain("OPENAI_BASE_URL");
  expect(INDEX_DOC).toMatch(/loopback base URL \(`localhost`, `127\.0\.0\.0\/8` or `::1`\)/u);
  expect(INDEX_DOC).toMatch(/no key is looked up[^.]*no `Authorization` header is sent/u);
  // Named server examples — without a claim ribo was tested on them.
  expect(INDEX_DOC).toContain("Ollama");
  expect(INDEX_DOC).toContain("llama.cpp");
  expect(INDEX_DOC).toContain("LM Studio");
  expect(INDEX_DOC).toMatch(/not been tested against any of them/u);
  // The server-side requirement, and the stub-only testing statement.
  expect(INDEX_DOC).toMatch(/must honour a JSON-schema `response_format`/u);
  expect(INDEX_DOC).toMatch(
    /tested this\s+route only against a stub server[^.]*not against a real local model/u,
  );
  // The local spend statement is described, ceilings intact.
  expect(INDEX_DOC).toMatch(/keeps its upper bound/u);
  expect(INDEX_DOC).toMatch(/real fee is likely zero/u);
});
