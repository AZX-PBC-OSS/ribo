// Unit tests for the public docs copy the front doors ship: README.md,
// docs/index.md, docs/guide/comparison.md. They pin T11's contract — the CLI
// is the first entry point on both front pages, install commands use the
// published `@azx-pbc` scope while the source still reads `@azx/`, the
// comparison page reflects the December 2026 landscape, and the README's
// write-back status matches docs/implementation/13-helix-platform-asks.md.
//
// They run under the Vitest `unit` project ("scripts/*.test.mjs" include);
// the dual-runner pattern below keeps them runnable under `node --test` too.
// Assertions are plain string/regex checks over the committed files: no docs
// build, no network, no model call.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const runner = process.env.VITEST ? await import("vitest") : await import("node:test");
const { test } = runner;

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Read a repo file relative to this test, so the subject is named in the failure. */
function doc(relativePath) {
  return readFileSync(`${repoRoot}/${relativePath}`, "utf8");
}

test("README.md puts the CLI loop first and the library second", () => {
  const readme = doc("README.md");
  const cli = readme.indexOf("Try it on your documents");
  const library = readme.indexOf("Build it into an app");
  assert.ok(cli !== -1, "README names the CLI entry point 'Try it on your documents'");
  assert.ok(library !== -1, "README names the library entry point 'Build it into an app'");
  assert.ok(cli < library, "the CLI entry point comes before the library entry point");
  // The CLI loop's content: draft, review, score, compare.
  assert.match(readme, /ribo schema init|drafts an extraction schema/u);
  assert.match(readme, /ribo corpus review|review/i);
  assert.match(readme, /ribo eval/u);
  // The backends: a subscription CLI or an OpenAI-compatible API, local included.
  assert.match(readme, /claude/u);
  assert.match(readme, /codex/u);
  assert.match(readme, /OpenAI-compatible/u);
  assert.match(readme, /local endpoint/u);
});

test("README.md installs under the published @azx-pbc scope and notes the source scope", () => {
  const readme = doc("README.md");
  assert.match(readme, /pnpm add -D @azx-pbc\/ribo-cli/u);
  assert.match(readme, /@azx-pbc\/ribo-cli/u);
  // One sentence says the source and import paths still read @azx/ until the
  // scope rename — the installed name and the in-repo name differ on purpose.
  assert.match(readme, /@azx\//u);
  assert.match(readme, /scope rename|until the scope/u);
  // The package table carries the CLI.
  assert.match(readme, /@azx\/ribo-cli/u);
});

test("README.md never claims the local route is fully local or Ollama-tested", () => {
  for (const page of ["README.md", "docs/index.md"]) {
    const text = doc(page);
    assert.doesNotMatch(text, /fully local/iu);
    assert.doesNotMatch(text, /tested with Ollama/iu);
  }
});

test("README.md's write-back status matches the Helix asks doc, which confirmed A1 on 2026-09-21", () => {
  const readme = doc("README.md");
  // The stale gate claim is gone.
  assert.doesNotMatch(readme, /gated on a Helix platform ask/u);
  // The confirmed one is present, dated like the implementation doc.
  assert.match(readme, /2026-09-21/u);
  assert.match(readme, /signs each Snugg Pro request server-side/u);
  // The adapter's HTTP writer exists (packages/ribo-adapter-snuggpro/src/write/writer.ts);
  // the "still to build" framing must not come back.
  assert.doesNotMatch(readme, /What remains is the/u);
});

test("docs/index.md presents the CLI first and keeps the tagline", () => {
  const index = doc("docs/index.md");
  assert.match(index, /Structured extraction you can check/u);
  const cli = index.indexOf("Try it on your documents");
  const library = index.indexOf("Build it into an app");
  assert.ok(cli !== -1, "the docs home names the CLI entry point");
  assert.ok(library !== -1, "the docs home names the library entry point");
  assert.ok(cli < library, "the CLI entry point comes before the library entry point");
  assert.match(index, /@azx-pbc\/ribo-cli/u);
  assert.match(index, /local endpoint/u);
});

test("docs/guide/comparison.md reflects the December 2026 landscape", () => {
  const comparison = doc("docs/guide/comparison.md");
  // Docling ships a beta schema-driven DocumentExtractor.
  assert.match(comparison, /DocumentExtractor/u);
  assert.match(comparison, /github\.com\/docling-project\/docling/u);
  // The "nobody has shipped local extraction" claim is gone, replaced by the
  // two shipped local paths.
  assert.doesNotMatch(comparison, /nobody has shipped/u);
  assert.match(comparison, /github\.com\/567-labs\/instructor/u);
  assert.match(comparison, /github\.com\/google\/langextract/u);
  // LangExtract as the closest source-grounded library.
  assert.match(comparison, /source locations/u);
  assert.match(comparison, /HTML review view/u);
  // The server-side claim about Ribo is gone; the CLI is a Node 24 program.
  assert.doesNotMatch(comparison, /has no server-side/u);
  assert.match(comparison, /Node 24/u);
});

test("docs/guide/comparison.md covers authoring and scoring, with Ribo's distinct position", () => {
  const comparison = doc("docs/guide/comparison.md");
  assert.match(comparison, /developers\.llamaindex\.ai\/llamaparse\/evaluate\//u);
  assert.match(comparison, /docs\.extend\.ai\/product\/evaluation\/overview/u);
  assert.match(comparison, /github\.com\/promptfoo\/promptfoo/u);
  assert.match(comparison, /free, MIT, local CLI/u);
  // The honesty note: eval scores values, not the extraction's own grounding.
  assert.match(comparison, /not whether the extraction's own quote is grounded/u);
});

test("docs/guide/comparison.md cites the Anthropic Citations limit and the dated pricing context", () => {
  const comparison = doc("docs/guide/comparison.md");
  assert.match(comparison, /platform\.claude\.com\/docs\/en\/build-with-claude\/citations/u);
  assert.match(comparison, /2026-12-01/u);
  assert.match(comparison, /reducto\.ai\/pricing/u);
  assert.match(comparison, /www\.extend\.ai\/pricing/u);
  assert.match(comparison, /docs\.mistral\.ai\/models\/ocr-4-1/u);
  assert.match(comparison, /Evaluated as of 2026-12-01/u);
});

test("docs/guide/comparison.md no longer links the generated /deep-dives/accuracy page", () => {
  const comparison = doc("docs/guide/comparison.md");
  assert.doesNotMatch(comparison, /\]\(\/deep-dives\/accuracy\)/u);
});
