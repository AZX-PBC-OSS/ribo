# Planning and authoring

Two commands author, one strategy executes. `ribo schema init` drafts an OpenAPI schema from real
samples; `ribo schema plan` authors and updates a reviewed semantic plan over that schema; the
`planned` strategy of `ribo eval` executes the plan and measures it. This page is the authoring and
reference guide for all three — the schema dialect itself lives in
[Writing a schema for ribo](/cli/schema), the record and verdicts in
[Scoring and comparing runs](/cli/scoring).

The worked example ships a finished plan at
`node_modules/@azx/ribo-cli/examples/basic-corpus/plan.json` — authored by hand so an installed user can read a complete artifact before running anything.

## When a plan is worth trying

A plan is worth measuring when the schema's shape or the run's errors give a reason to cut the
calls differently. Three such reasons, each observable before or without spending:

- `ribo schema inspect` reports a **per-group shape with a group cut into parts** — a group too
  wide for one call, split across several by the split caps;
- **leaves answered from the same passage sit in different groups** — no single call reads the
  context that decides both, so each is answered half-blind;
- **errors cluster in a split group** — the calls a group was cut into are where the wrong and
  missed verdicts pile up.

For a schema that inspects as a plain single-shot shape with nothing split and no cross-group
context, a plan is unlikely to matter: there is nothing to re-cut. The cost of finding out is one
authoring call under its own spend estimate and `--max-spend` ceiling — and
[`schema inspect --plan`](/cli/schema#threshold-rows) sizes the result before any `eval` run
spends on it.

## `schema init`: draft the schema from samples

```sh
ribo schema init ./notes.txt ./spoken-case --backend claude-cli --model claude-haiku-5-5
```

Each sample is a direct text file, a **bare PDF**, a **plain folder** of inputs, or an existing
corpus case folder with any
number of declared
inputs — the transcripts, texts and documents the draft will be evidence for, loaded in the case's
declared order. A bare PDF loads as a one-input document sample named after the file: its
`pageCount` is measured from the file itself through the same pdf.js path eval transcribes with,
and its `capturedAt` is the run instant, overridable with `--captured-at <iso 8601 datetime>`
(refused when no sample is a bare PDF). No file timestamp and no PDF metadata date is ever read,
and a case folder's declared capture block is passed through untouched. A directory without
`case.json` loads as one sample named after the directory: its `.pdf`, `.txt` and `.md` files are
its inputs, in byte-wise file-name order (dotfiles are skipped; any other extension, a
subdirectory, a link and an empty folder are refused by name, and a directory holding `manifest.json` is
refused with the fix "pass its case folders"). One stderr line states each such sample's inferred
order, and `inputs` in the scaffolded `case.json` is where to change it — the order is a stated
default, never a silent one. The draft is
**evidence-linked**:
every leaf it proposes carries guidance grounded in what a sample actually said, not invented
structure. On the wire the draft is **flat**: the model writes two lists — `groups` (each a
path and a description; the root group's path is empty; a collection group's path ends in `[]`
and its description is the row rule) and `fields` (each a full dotted path such as
`equipment[].indoorModelNumber`, with its kind, description, evidence and the `optional`,
`format`, `freeText` and `enum` marks). Code assembles the declaration tree from the lists, so
the model never writes a deeply nested reply — a real trial showed nested replies failing on
one surplus closing brace — and the wire schema stays strict-compatible: no `oneOf`, no `$ref`,
every object closed with all properties required, optional members sent as null. Within a
group, members assemble in field order, a sub-group sitting where the first field beneath it
sits; an undeclared parent, a duplicate path, a path that is both a group and a field, an empty
group or a malformed segment is named back to the model for repair. The prompt also asks for one fact per leaf: a value that combines an identifier, a
location, a quantity or a description becomes separate leaves — for example an indoor unit's model
number and the indoor unit's location, never one `indoorUnitDescription` holding both. When a
draft (or your own edit) still combines facts, split it by hand the same way, and reserve
`freeText` ([scoring](/cli/scoring)) for answers that are genuinely prose. With `--corpus`, the
command also scaffolds a corpus directory beside the schema; the
scaffold's `expected` maps and instructions stay **empty** — a draft never invents expected
answers, prompt wording or defaults. The empty expected maps then go through `ribo corpus
propose` and `ribo corpus review` ([the corpus format](/cli/corpus)), and every proposal is
confirmed by the author before it is scored; prompt instructions stay the author's to write.

A real corpus usually holds more samples than a draft needs. Draft from a few representative
samples and scaffold all of them: repeatable `--draft-from <sample>` names the samples the draft
reads, by loaded sample name (a bare file's basename without extension, a case folder's case id, a
plain folder's directory name), matched exactly as passed. The prompt, the spend estimate and
evidence validation cover only the named samples; every passed sample still loads, transcribes and
scaffolds as a case, so a full corpus arrives in one command. `--draft-from` requires `--corpus`,
and a name matching no passed sample is refused before any spend — as is an unreadable
non-drafting sample, because every sample loads before the estimate. An estimate above `--max-spend`
that drafts from more than one sample also names `--draft-from` as a fix, together with
`--corpus` when the run has none: drafting from fewer samples prices less. Without the flag,
every sample is drafted from, exactly as before.

A failed call is retried within one shared per-call budget, `--max-retries <n>` (default 2; `0`
removes the retry multiplier): a transport failure, or a reply that never conforms to the declared
shape on a CLI backend, draws an attempt from that budget — the shape attempts and the transport
retries never multiply. A reply that conforms but fails the evidence rules is a semantic repair,
priced as its own round as before. The flag is the same number the estimate prices, so the bound
stays an upper bound. When every attempt fails, the message says how many attempts were made,
names the last problems and, when the draft input is large, suggests drafting from fewer samples
with `--draft-from`. That failure also saves every rejected reply verbatim — the CLI shape
attempts and the semantic repairs alike — outside the corpus folder: beside `--out`, or in a temp
directory when there is none, with the message naming where. Nothing is written when the draft
succeeds, and no credential or environment value is ever included in what is saved. A successful
draft prints one stderr line saying how many transport attempts it used and how many replies were
rejected along the way — shape rejections and semantic repairs alike; with one attempt and nothing
rejected, it says the draft conformed on the first attempt.

Output discipline matches `eval`: without `--out`, stdout is the complete schema alone; `--out`
writes a distinct new file and never overwrites an existing path. Every run prints an upper-bound
spend estimate to stderr before the first call and refuses above `--max-spend`.

Review the draft the way any schema is reviewed: read the guidance, check the groups against what
your documents talk about, and size it with `schema inspect`.

## `schema plan`: author the semantic layout

A plan is a small versioned JSON artifact over the schema's field inventory: the exact leaf paths
(`fieldPaths`) and an ordered list of named **semantic pieces**, each carrying a subset of those
paths plus the description the extraction prompt will read. Validation is exact — every schema
leaf appears in the pieces exactly once, and no piece names a path the schema does not have.

```sh
ribo schema plan ./schema.json --backend openai-compatible --model gpt-4o
```

The model proposes; you review. The reviewable surface is the pieces themselves: their names,
their descriptions, and which leaves belong together — a semantic decision about what one call
should read about. Re-author, edit the JSON, or hand-write one; the artifact is data, and nothing
in the execution path cares who wrote it.

### Freshness, staleness and `--update`

A stored plan can drift from the schema it was planned over. `ribo schema plan --update` reads the
stored plan, compares it with the current schema **without a model call**, and reports:

- **unchanged** — the plan matches the schema.
- **fingerprint-only** — the schema's bytes changed but its field membership did not; one note,
  and the plan stays valid.
- **stale** — field membership drifted (leaves added or removed). The plan is refused by
  `eval`, and the fix is `ribo schema plan --update`.

An update keeps your reviewed assignments: removed leaves drop out of their pieces, and only added
leaves go to the model to be placed. A schema with no added leaves needs no model call; one with
added leaves spends one call under the same estimate and `--max-spend` ceiling.

### The two update output forms

Both forms write a **complete** artifact; an update never modifies the stored input plan:

- without `--out`, the complete JSON plan is on **stdout** — redirect it where you like;
- with `--out <file>`, the complete plan is written to that **distinct new file** and stdout stays
  empty.

Neither form is an in-place edit: `--update ./plan.json` reads `plan.json` and writes the result
somewhere else, always.

## Executing the plan: the `planned` strategy

```sh
ribo eval --corpus ./corpora/workshop --backend claude-cli --model claude-haiku-5-5 \
    --strategy planned --plan ./plan.json --out ./runs
```

Two refusal directions, both usage errors before any work starts:

- **planned without `--plan`** is refused — the strategy has nothing to execute;
- **`--plan` without a planned rung** is refused — an ordinary arm must not inherit a plan's
  identity silently.

The plan is checked against the corpus schema before preflight, transcription or spend: a **stale**
plan is refused with the membership drift named; a plan that cannot be built into calls at all
(unbuildable under the split caps) is refused with the construction error — exit 2, no report, no
records. Fingerprint-only drift prints one note and the run continues.

### Spend, records and compare

A planned arm is estimated, capped and persisted like any other arm: the estimate prices the same
`--model`, the ceiling is the same `--max-spend`, and the record lands beside the others. The
run-side bound — how core's dry run over the plan, the ladder rungs and the retry and consensus
multipliers become one number — is [Spend](/cli/spend); what the record carries and how `compare`
reads the settings axis is
[Scoring and comparing runs](/cli/scoring#planned-arms-and-record-identity).
What is different is identity: the record's optional `settings.planFingerprint` names the exact plan the
arm executed. The field is **additive at record version 1** — old records and new records share
one version, records from planned and unplanned arms line up in the same directory, and `compare`
works unchanged across them. An older reader validates v1 settings strictly, so it refuses a
planned record's unknown key rather than silently treating two different layouts as the same
run; unplanned records read as before.

## Row citations: the direct-first owner rule

A collection row's citations must have exactly one owner, decided at **authoring** time from the
plan alone:

- the owner is the **earliest piece in plan order that carries a direct leaf** of the row — a leaf
  one level below the row's path;
- nested descendants are consulted **only** for a row with no direct leaves anywhere in the plan;
- the row's citation is emitted on the owner piece's **first packed call**.

In practice: if `upgrades.measure` and `upgrades.estimatedCost` sit together in one piece, that
piece owns every `upgrades` row's citation, whichever piece mentions other parts of the row. The
rule needs no configuration — it falls out of the plan you authored.

## Thresholds, with and without a plan

`ribo schema inspect --plan` measures the plan's actual packed calls, which is what a
piece-character threshold then judges; without a plan, the same threshold judges the rule-based
worst piece. The exact row semantics — the `shared` depth layout, the one-based size-split call
labels, and the exit codes — are pinned in
[Writing a schema for ribo](/cli/schema#threshold-rows).

## The library path, not the CLI path

In a host application the plan is executed by core, not the CLI: parse the same artifact with
`parseSchemaPlan` and hand it to `plannedExtractor`, both exported from `@azx/ribo-core`. The CLI
is the measuring bench; production imports core.

No claim is made here — or anywhere — that a plan improves accuracy. A plan changes how calls are
cut and what each call is asked; whether that helps your corpus is a measurement, and
`ribo eval` and `ribo compare` exist to make it.
