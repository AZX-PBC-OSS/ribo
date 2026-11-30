// Unit tests for the accuracy-page generator (scripts/generate-accuracy-page.mjs). They run
// under two runners by design: the Vitest `unit` project ("scripts/*.test.mjs" include) and
// the declared `node --test scripts/generate-accuracy-page.test.mjs` check. Vitest sets
// VITEST in its workers, so the runner is picked on that; assertions stay on
// node:assert/strict so they mean the same thing under either.
//
// Everything runs in-process against a committed fixture corpus
// (scripts/test-fixtures/generate-accuracy-page/corpus/): the tests that render a page point
// `main()`'s `out` at a temp file, and the tests that need a records directory write one into
// a fresh temp dir. Nothing writes into the repo, no test spawns the script as a bare-node
// subprocess (which would resolve `@azx/ribo-cli` to `dist/` and couple the suite to a prior
// build) and no test makes a model call.
//
// Fixture records get their fingerprints stamped at test time — computed from the fixture
// corpus with the same exported CLI functions the generator uses — rather than committed
// precomputed: a committed fingerprint would silently rot on any whitespace-level fixture
// edit. The "stale" variants substitute a different 64-hex key. The fixture tree deliberately
// holds no Snugg fixture schema file, so a surviving fixture-file-hash staleness check would
// make every "current" test fail rather than pass vacuously.

import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const runner = process.env.VITEST ? await import("vitest") : await import("node:test");
const { test, afterEach } = runner;

import { corpusFingerprint, loadCorpus, runFingerprint } from "@azx/ribo-cli";

import {
  bucketCounts,
  collectProblems,
  grid as gridSection,
  main,
  workedExample,
} from "./generate-accuracy-page.mjs";

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "test-fixtures",
  "generate-accuracy-page",
);

/** Assert the fixture exists before asserting on it — a mistyped name would otherwise pass vacuously. */
function fixture(name) {
  const dir = path.join(FIXTURES, name);
  if (!existsSync(dir)) throw new Error(`fixture missing: ${dir}`);
  return dir;
}

const CORPUS_DIR = fixture("corpus");
const CORPUS = loadCorpus(CORPUS_DIR);

const LEAF_PATHS = [
  "attic.atticInsulation",
  "attic.atticInsulationDepth",
  "basedata.basedataConditionedFloorArea",
  "basedata.basedataYearBuilt",
];

function cell(overrides = {}) {
  return { verdict: "correct", expected: null, got: null, origin: "none", ...overrides };
}

/** A dense grid over LEAF_PATHS × [case-one, case-two] covering all five verdicts. */
function grid() {
  return {
    "basedata.basedataYearBuilt": {
      "case-one": cell({
        verdict: "correct",
        expected: "1975",
        got: "1975",
        sourceSpan: "built in seventy-five",
        origin: "explicit",
      }),
      "case-two": cell({
        verdict: "hallucinated",
        expected: null,
        got: "Victorian",
        origin: "explicit",
      }),
    },
    "basedata.basedataConditionedFloorArea": {
      "case-one": cell({ verdict: "unscorable", reason: "unmentioned" }),
      "case-two": cell({}),
    },
    "attic.atticInsulation": {
      "case-one": cell({
        verdict: "correct",
        expected: 38,
        got: 38,
        sourceSpan: "R-38 up top",
        origin: "explicit",
      }),
      "case-two": cell({
        verdict: "missed",
        expected: 12,
        got: null,
        sourceSpan: "about a foot of blown-in",
        origin: "explicit",
      }),
    },
    "attic.atticInsulationDepth": {
      "case-one": cell({}),
      "case-two": cell({
        verdict: "wrong",
        expected: "10-12",
        got: "16-18",
        origin: "explicit",
      }),
    },
  };
}

const TOTALS = {
  cases: 8,
  correct: 3,
  wrong: 1,
  missed: 1,
  hallucinated: 1,
  unscorable: 1,
  judged: 8,
  answered: 5,
  freeText: 0,
  answerRate: 5 / 8,
  accuracyOverAnswered: 3 / 5,
  accuracyOverAll: 3 / 8,
};

/** A valid new-format record, stamped with the fixture corpus's current keys. */
function record(overrides = {}) {
  return {
    contractVersion: 4,
    capturedAt: "2026-11-20T12:00:00.000Z",
    corpus: {
      name: "accuracy-page-fixture",
      fingerprint: corpusFingerprint(CORPUS),
      provenance: "synthetic",
    },
    fingerprint: runFingerprint(CORPUS.schemaDocument, CORPUS.manifest.prompt),
    backend: "codex-cli",
    model: "gpt-test",
    settings: { strategies: ["single-shot"] },
    totals: TOTALS,
    leafPaths: LEAF_PATHS,
    grid: grid(),
    history: [],
    ...overrides,
  };
}

let tempDirs = [];

function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), `accuracy-page-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
});

/** Write records into a fresh temp records directory; return its path. */
function recordsDir(records) {
  const dir = tempDir("records");
  records.forEach((r, i) => {
    writeFileSync(
      path.join(dir, `${String(i + 1).padStart(2, "0")}-${r.backend}.json`),
      `${JSON.stringify(r, null, 2)}\n`,
    );
  });
  return dir;
}

/** Run main() against a records dir (or record list) and the fixture corpus; return the page. */
function page(records, corpusDir = CORPUS_DIR) {
  const out = path.join(tempDir("out"), "accuracy.md");
  main([typeof records === "string" ? records : recordsDir(records), corpusDir], {
    out,
    log: () => {},
  });
  return readFileSync(out, "utf8");
}

test("the fixture corpus tree carries no Snugg fixture schema file — staleness cannot be a fixture-file hash", () => {
  const names = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else names.push(name);
    }
  };
  walk(CORPUS_DIR);
  assert.ok(!names.includes("snugg-fields-json-schema.json"));
});

test("usage: an invocation with no arguments fails naming the records directory", () => {
  assert.throws(() => main([]), /records directory/);
});

test("usage: an invocation with only the records directory fails naming the corpus directory", () => {
  assert.throws(() => main([tempDir("arg")]), /corpus directory/);
});

test("a records directory that does not exist renders the empty state, naming ribo eval", () => {
  const text = page(path.join(tempDir("missing"), "nope"));
  assert.match(text, /No accuracy runs have been published yet/);
  assert.match(text, /ribo eval/);
  assert.match(text, /--out/);
  // Exactly one empty state, and the old gate is not what produces the first run.
  assert.doesNotMatch(text, /manual acceptance gate/);
});

test("an old-format record in the records directory makes the generator throw, naming the file", () => {
  const dir = tempDir("old-format");
  cpSync(fixture("old-format-record.json"), path.join(dir, "current-codex-cli.json"));
  assert.throws(() => page(dir), /current-codex-cli\.json/);
});

test("records present but the corpus directory missing fails loudly, naming the corpus directory, and writes no page", () => {
  const out = path.join(tempDir("no-corpus"), "accuracy.md");
  assert.throws(
    () =>
      main([recordsDir([record()]), path.join(tempDir("no-corpus"), "nope")], {
        out,
        log: () => {},
      }),
    /corpus directory/,
  );
  assert.equal(existsSync(out), false);
});

test("a current record renders without the stale notice, naming its backend, model and settings", () => {
  const text = page([record()]);
  assert.doesNotMatch(text, /ar-stale/);
  assert.match(text, /<code>codex-cli<\/code>/);
  assert.match(text, /<code>gpt-test<\/code>/);
  assert.match(text, /single-shot/);
  // Numbers derive from the record's own fields, never hard-coded corpus figures.
  assert.match(text, /nothing to find<\/b>, 2 slots/); // the record's own absent count
  assert.match(text, /would score 8 of those/); // leafPaths × cases, derived
  assert.match(text, /4 fields down, 2 captures across/);
  assert.match(text, /4 &times;[\s\S]*2 = 8 slots/);
});

test("base and planned v4 records render with visible plan identity and unchanged staleness", () => {
  const identity = "c".repeat(64);
  const base = record();
  const planned = record({
    settings: { strategies: ["planned"], planFingerprint: identity },
  });
  assert.equal(base.contractVersion, 4);
  assert.equal(planned.contractVersion, 4);

  const text = page([base, planned]);
  assert.ok(text.includes(identity));
  assert.match(text, /Plan fingerprint/);
  assert.doesNotMatch(text, /ar-stale/);

  const stale = record({
    fingerprint: "a".repeat(64),
    settings: { strategies: ["planned"], planFingerprint: identity },
  });
  const staleText = page([stale]);
  assert.match(staleText, /ar-stale/);
  assert.ok(staleText.includes(identity));
});

test("a record whose run fingerprint differs from the current corpus's renders stale", () => {
  const stale = record({ fingerprint: "a".repeat(64) });
  assert.notEqual(stale.fingerprint, runFingerprint(CORPUS.schemaDocument, CORPUS.manifest.prompt));
  assert.match(page([stale]), /ar-stale/);
});

test("a record whose corpus fingerprint differs from the current corpus's renders stale", () => {
  const stale = record({
    corpus: { name: "accuracy-page-fixture", fingerprint: "b".repeat(64), provenance: "synthetic" },
  });
  assert.notEqual(stale.corpus.fingerprint, corpusFingerprint(CORPUS));
  assert.match(page([stale]), /ar-stale/);
});

test("two records differing only in backend render as two current headed sections, each naming its own backend and model", () => {
  const text = page([record(), record({ backend: "claude-cli", model: "claude-test" })]);
  assert.match(text, /## codex-cli · gpt-test/);
  assert.match(text, /## claude-cli · claude-test/);
  assert.doesNotMatch(text, /ar-stale/);
});

test("a record without the hazards extension renders no hazards section", () => {
  assert.doesNotMatch(page([record()]), /ar-gates/);
});

test("a record carrying the self-describing hazards extension renders its counts", () => {
  const withHazards = record({
    hazards: { kind: "gate-hazards", version: 1, counts: { fuelDropped: 0, spanFabricated: 2 } },
  });
  const text = page([withHazards]);
  assert.match(text, /ar-gates/);
  assert.match(text, /fuelDropped/);
  assert.match(text, /spanFabricated/);
  assert.match(text, /gate-hazards/);
});

test("a run with no captured and no fault cells renders — an absent worked-example row leaves no blank line", () => {
  // The all-failed baseline's shape: answered 0, so no captured cell exists to show, and a
  // row that renders "" used to survive the join as a blank line and trip the page guard.
  const quiet = grid();
  quiet["basedata.basedataYearBuilt"]["case-one"] = cell({});
  quiet["basedata.basedataYearBuilt"]["case-two"] = cell({});
  quiet["attic.atticInsulation"]["case-one"] = cell({});
  quiet["attic.atticInsulationDepth"]["case-two"] = cell({});
  const run = record({ grid: quiet });
  const example = workedExample(run);
  assert.deepEqual(
    example.split("\n").filter((line) => line.trim() === ""),
    [],
  );
  assert.doesNotMatch(example, /ar-eg-ok/);
  assert.doesNotMatch(example, /ar-eg-fault/);
  const text = page([run]);
  assert.match(text, /Missed it\./);
});

// ---------------------------------------------------------------- verdict lookups
// An out-of-vocabulary verdict is refused at record-parse time, so each lookup path is
// driven directly with a synthetic cell — one test per path, so fixing one fall-through
// and leaving another silent fails the suite.

/** A valid record with exactly one cell's verdict replaced by an out-of-vocabulary one. */
function bogusRun() {
  const run = record();
  run.grid["attic.atticInsulation"]["case-one"].verdict = "bogus";
  return run;
}

test("a v4 record's presence-only cells render found, and the persisted free-text count surfaces", () => {
  const answered = grid();
  answered["attic.atticInsulation"]["case-one"] = cell({
    verdict: "answered",
    expected: "The homeowner pays the utility company.",
    got: "Utility payments fall to the homeowner.",
    origin: "explicit",
    freeText: true,
  });
  const run = record({
    totals: { ...TOTALS, freeText: 1 },
    grid: answered,
  });
  const text = page([run]);
  // The presence answer is found — wording aside — and the persisted count
  // is surfaced, never recomputed.
  assert.ok(text.includes("Free text"));
  assert.ok(text.includes("1"));
  assert.ok(bucketCounts(run).captured > 0);
});

test("the per-record verdict tally throws on an out-of-vocabulary verdict", () => {
  assert.throws(() => bucketCounts(bogusRun()), /unknown verdict "bogus"/);
});

test("the worked-example section throws on an out-of-vocabulary verdict", () => {
  assert.throws(() => workedExample(bogusRun()), /unknown verdict "bogus"/);
});

test("the coverage grid's cells throw on an out-of-vocabulary verdict", () => {
  assert.throws(() => gridSection(bogusRun(), new Map()), /unknown verdict "bogus"/);
});

test("the problems list throws on an out-of-vocabulary verdict", () => {
  assert.throws(() => collectProblems(bogusRun()), /unknown verdict "bogus"/);
});
