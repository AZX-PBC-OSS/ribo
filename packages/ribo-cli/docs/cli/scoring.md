# Scoring and comparing runs

`ribo eval` scores one run against one corpus, leaf by leaf, and reduces every leaf of every case
to a verdict. The verdicts, the three rates built from them, and the record the run persists are
this page.

## The verdicts

A leaf is **judged** when the case expects something of it: an `asserted` entry, or a
`declared-absent` one (explicit or from a covering default). The verdict follows from the
expectation and what the run produced:

| Expectation     | The run produced                               | Verdict        |
| --------------- | ---------------------------------------------- | -------------- |
| asserted        | the expected value, or one of its alternatives | `correct`      |
| asserted        | a different value                              | `wrong`        |
| asserted        | no value                                       | `missed`       |
| declared-absent | no value                                       | `correct`      |
| declared-absent | a value                                        | `hallucinated` |
| —               | not judgeable                                  | `unscorable`   |

`hallucinated` is its own verdict, not a flavour of `wrong`: the case said nothing happened, and
the run said something did.

**Declared-absent is not an asserted `false`.** The two are different claims and they score
differently. Take a boolean leaf `insulation.present`: an entry
`{ "status": "asserted", "value": false }` claims the document _says_ there is no insulation — a
run producing `false` is `correct`, `true` is `wrong`, and no value is `missed`. An entry
`{ "status": "declared-absent" }` claims the document says _nothing_ about insulation — a run
that leaves the leaf empty is `correct`, and a run that produces any value at all, `false`
included, is `hallucinated`. Assert `false` when the document denies; declare absent when it is
silent.

`unscorable` always carries its reason: `unmentioned` (the corpus says nothing about the leaf),
`incomparable-expectation` (an enum or literal expectation naming no member the schema declares —
a corpus authoring fault, reported rather than scored as wrong), or `unreviewed-proposal` (the
entry is a proposal still awaiting review). A pending proposal's cell is in no denominator,
whatever the run produced — an unreviewed model answer is never a measurement — but the cell is
still written: it carries the proposed value and what the run produced, labelled with the reason,
so a reader sees what would have been judged. An unscorable cell counts in no denominator.

A case whose extraction **failed** is judged over every leaf and earns no credit for silence:
every asserted leaf is `missed`, and every declared-absent leaf is `missed` too — the failure
said nothing, so its silence is not a chosen abstention. The cells stay judged: they count in
accuracy-over-all's denominator and never in its numerator, so a run that produced nothing scores
zero rather than reading as accurate, and its answer rate is visibly zero rather than quietly
absent. A failed case's pending proposals are in no denominator either — they stay `unscorable`.

### Nothing unreviewed is a measurement

A pending proposal contributes to no rate ([Proposals and review state](/cli/corpus)). Partial
review stays useful: three reviewed cases give a real measurement over those three. When a corpus
holds pending proposals, `ribo eval` prints one stderr line stating how many pending cells will
not be judged, how many cases hold at least one of them, and how many cells are judged — and
saying that the rates cover the reviewed cells only and are not a measurement of the pending
ones — naming `ribo corpus review`. The run still pays extraction for every
case — eval has no case selector; proposing and reviewing **per case** is the budget path.

When the corpus holds no judgeable expectation at all — every entry a pending proposal, or no
entries at all (a fresh scaffold) — `ribo eval` refuses before transcription, the spend estimate
and any model call (exit 2, empty stdout): with pending proposals the refusal names
`ribo corpus review`; with none, `ribo corpus propose`. This is a deliberate change of today's
behaviour for an expectation-free corpus, which previously ran, spent and recorded nothing
judged. Every other corpus — any corpus with at least one judgeable expectation — loads, scores,
fingerprints and records exactly as before; the expectation-free corpus is the exception.

Two rules decide whether the produced value _is_ the expected one:

- **The normalisation bridge.** Two strings that differ only in case, whitespace or trailing
  punctuation are the same; two numbers that are numerically equal are the same (a spoken number
  and its digits included). Nothing else is folded — no stemming, no synonyms.
- **The date fold** — only on a leaf the schema declares as a date (see below).
- **Collections align by row** — see [Row alignment](#row-alignment) below.

### The date fold

A string leaf whose schema declares `format: "date"` compares values as calendar dates
([ADR 0058](/adr/0058-a-date-compares-as-a-date-and-free-text-is-presence-only)). The forms are
exactly these, and nothing else:

- **ISO** — `2026-05-13`;
- **English month names**, full or three-letter, either side of the day — `Jun 12, 2026`,
  `12 June 2026`;
- **Slash numeric** — `5/13/26`, `24/04/2026`, read in the order the corpus manifest's
  `scoring.dateOrder` declares: `"month-first"` (the default) or `"day-first"`.

A two-digit year follows a fixed pivot: `00`–`68` read as 2000–2068, `69`–`99` as 1969–1999.
Days are validated against the real calendar — month lengths and leap years — by arithmetic,
never `Date.parse`. Two values naming the same date are the same answer, whatever form each was
written in. A value that parses under no form — an out-of-vocabulary writing, an impossible
date such as February 30th — is compared as the string it is, by the plain folds above; it is
never silently equal to anything. A leaf without the format never date-folds: a plain string
leaf scores `"5/13/26"` against `"2026-05-13"` as `wrong`, and the corpus can list the second
writing as an alternative.

### Free text is presence only

A corpus manifest may declare leaves **free text** — sentence-valued leaves whose wording varies
from one document to the next. A free-text leaf is never scored on wording
([ADR 0058](/adr/0058-a-date-compares-as-a-date-and-free-text-is-presence-only)); it is judged
on presence:

| Expectation     | The run produced | Verdict        |
| --------------- | ---------------- | -------------- |
| asserted        | any value        | `answered`     |
| asserted        | no value         | `missed`       |
| declared-absent | a value          | `hallucinated` |
| declared-absent | no value         | `correct`      |

The declaration lives in the manifest's `scoring` block, alongside the date order the date fold
reads:

```json
{
  "scoring": {
    "dateOrder": "day-first",
    "freeText": ["rooms.finding"]
  }
}
```

Free-text paths must name string leaves of the corpus's schema — a collection's leaf at its
element-relative path included — and the loader refuses an unknown or unsuitable one by path.
A collection's free-text leaf aligns its rows by presence, not wording: a row that produced a
value is `answered`, never `wrong`.

Free-text judgements keep the **answer rate** company — they count in judged and answered and
so in the answer rate — and they count in their own `freeText` total, in the run record and on
the stderr totals line. They enter **neither accuracy numerator nor denominator**: an answer
that was never compared to wording cannot read as a correct one, and cannot read as a wrong one
either. A free-text leaf whose cell is `unscorable` (unmentioned, or a pending proposal) counts
as any unscorable cell does: in nothing.

### Row alignment

A collection's leaves are not scored as one all-or-nothing list. Each collection's **rows align
once**, and every leaf of the collection shares the alignment:

- the **expected rows** are the instance ordinals the collection's leaves mention (`"0"`,
  `"1"`, … — the union across the collection's leaves, in ordinal order);
- the **produced rows** are the run's own instances of the collection;
- the two are **paired to maximise agreeing leaf values** under the normalisation bridge —
  deterministically, with ties broken by order — so one extra, missing or reordered row does not
  shift every leaf's answer by one.

Each leaf then takes **one verdict per row**:

- a row with a partner is `correct` or `wrong` by the same rule a scalar leaf follows;
- an expected row with no partner is `missed`, for each leaf that asserts it;
- a produced row with no partner is `hallucinated`, for each leaf it fills;
- an ordinal a leaf's expectation does not mention is judged not at all for that leaf — the
  corpus's sparse map applies per row as it does per leaf.

Nested collections — a collection inside a collection's row — align level by level: the outer
rows pair first, and each aligned pair's inner rows align on the inner leaves alone.

The run's totals and rates count these row verdicts, not the cell: a collection with twenty
expected rows contributes twenty judgements per leaf, so a near-perfect list scores
near-perfectly instead of failing as one wrong cell. A collection cell's own `verdict`
summarises its rows — `correct` (or `answered`, on a free-text leaf) when every row is, otherwise
the most severe verdict present (`wrong`, then `missed`, then `hallucinated`) — and the record's
per-leaf, per-case grid still has one cell per leaf, with the cell's `rows` carrying the per-row
verdicts ([ADR 0055](/adr/0055-a-collections-rows-align-once-shared-by-its-leaves)).

## Judged origins and circularity

A run over confirmed proposals looks, cell for cell, like a run over hand-written answers — so
every record and report says where its judged cells' expectations came from (R8). Each cell of a
proposal-bearing corpus's record carries a `review` member: the review class — `hand-written`,
`accepted-unchanged` or `corrected` — and, when the entry carries a proposal, the proposer's
backend and model. A judged cell resolved from a covering default carries no `review` member and
counts as hand-written wherever a summary needs a class for it.

The record also carries an `expectations` summary: the judged cells by review class (the counts
sum to the judged total), the judged cells per proposer backend and model, and the count of
accepted-unchanged cells whose proposer is the record's own backend and model. Every count is
computed from the scored cells only, and no rate is split by origin — corrected cells are
selected for difficulty, so a rate over them would mislead.

When that same-model count is non-zero, `ribo eval` says so on stderr: for those cells the run
measures agreement with the scored model's own proposal, not accuracy against an independent
answer. Circularity cannot be prevented — a subscription user may have one model, and similarity
cannot be detected — so it is shown instead. The recommendation in
[Proposals and review state](/cli/corpus) stands: propose with a model that is not the one being
scored; that reduces the correlation without removing it. The corpus fingerprint covers each
case's expectations whole, review state and proposal provenance included, so two records whose
proposers differ never compare as the same questions.

## The three rates

Every report and record states three rates, always together, because any two read as a
contradiction when the third is missing:

- **Answer rate** — of the judged cells, the fraction where the run produced a value at all.
  Coverage; free-text presence judgements count here.
- **Accuracy over answered** — of the cells where the run produced a value, the fraction that were
  `correct`. The quality of what was said; the number that ignores the misses. (A `correct` cell
  on a declared-absent leaf was never said, so it counts here in neither the numerator nor the
  denominator; free-text presence judgements are excluded from both sides too — see above.)
- **Accuracy over all** — of the judged cells, the fraction that were `correct`. The quality of
  the whole run. Free-text presence judgements are excluded from both sides: they count in the
  record's own `freeText` total instead.

A run that answers almost nothing scores a perfect accuracy-over-answered and a poor
accuracy-over-all; a run that answers everything wrongly scores the reverse. The answer rate tells
the two apart. A rate whose denominator is zero is `null`, never NaN.

As each arm finishes, `ribo eval` prints one totals line to stderr — identified by arm number and
ladder, carrying the judged and answered cell counts, every verdict counter, and these three
rates — matching that arm's totals in the stdout report and its record, so a run log never has
to be dug out of the JSON to read the scores.

When the corpus holds pending proposals, the arm also prints one **provisional accuracy over
all** — the rate that would read if every pending proposal were accepted (ADR 0056). It is the
same scorer over the same results with every pending entry confirmed, recorded on the record
beside the reviewed totals, and always labelled provisional: pending proposals are unreviewed
model answers, so the figure says what the run would measure if the reviewer accepted
everything, never what it did measure. The reviewed three rates above it remain the
measurement.

## The run record

Each arm of a run persists one record — the source of truth every view renders. It is written
whole (a temp file, then a rename), never overwritten (a colliding name gets a suffix), to
**`./ribo-eval-runs/` beside the working directory**, or to the directory `--out` names; the
report's per-arm `record` field names the path. The record is a versioned JSON document
(`contractVersion` owned by the CLI) carrying the corpus's name and fingerprint, the run's
identity in plain text — backend, model, settings and the run fingerprint over the schema and the
prompt — the totals, the leaf paths, the dense per-leaf, per-case grid of cells, and the lineage
of earlier records of the same identity in the same directory. A record is zod-parsed on read; a
malformed one is a refusal, never a silent drop.

The stdout report is the arms' summary — settings, per-case results, totals, fingerprint, record
path — written only once every arm's record is on disk; a proposal-bearing run's per-arm block
carries the same `expectations` summary its record does. A multi-arm run also prints a cross-arm
comparison summary to stderr, rendered by the same code `ribo compare` uses.

The manifest's `scoring` block is part of the run fingerprint — the identity field above — but
only when it declares something: an absent block, an empty one and one holding only defaults all
hash exactly as before the block existed, so every earlier record keeps its identity. A corpus
that gains or drops a declared date order or free-text list changes how its runs are judged, so
its records stale like a schema edit does.

The per-cell `review` member and the record-level `expectations` summary were additive at record
version 1, on the `planFingerprint` precedent: a run over a corpus that holds no proposal writes
neither, so every record stayed byte-identical to the earlier format's output. **Record version
2** carries the row-aligned scoring: a collection cell's `rows` member holds the per-row
verdicts, and the totals count them row by row, so a record's totals are no longer comparable to
a v1 record's ([ADR 0055](/adr/0055-a-collections-rows-align-once-shared-by-its-leaves)). The
schema is strict and versioned, so an older reader refuses a v2 record rather than misreading
its totals, and a current reader refuses a v1 record rather than reading its whole-list cells as
row judgements. **Record version 3** adds the optional `provisional` figure — the blanket-
acceptance accuracy over all described above ([ADR 0056](/adr/0056-a-no-match-text-search-confirms-a-proposed-absence))
— written only when the corpus holds pending proposals, so a fully reviewed corpus's records
stay byte-identical to a v2 record's output bar the version itself. **Record version 4** adds
the free-text scoring ([ADR 0058](/adr/0058-a-date-compares-as-a-date-and-free-text-is-presence-only)):
the `answered` verdict in the cell and row vocabularies, an optional `freeText: true` member on
a presence-only cell, and a `freeText` total beside the other counters — counted in its own
number, never in accuracy. A corpus with no free-text declarations writes none of the new cell
members and totals a `freeText` of zero.

## The per-group arm's inventory anchor

The per-group arm anchors every collection group the split cuts across more than one call on one
schema-driven inventory pass (ADR 0053). The anchor exists because each piece's call, left to
itself, decides how many rows the list has — and the pieces' answers recombine by position, so two
calls that disagree on the count failed the merge outright, and two that agreed in a different
order would have misaligned every row silently. With the anchor, one inventory call lists the
rows once and every piece's reply keys its elements to those rows, so the rows stay aligned no
matter what each piece's own reply looked like.

The anchor is not a setting — it is what the arm does. A group whose inventory finds more rows
than the instance cap allows refuses that case with the cap and the count named, rather than
truncating the list; the cap exists so a runaway inventory fails loudly. A schema with no list
too wide for one call runs exactly as it did before the anchor existed — same calls, same counts.

## The per-row arm

The per-row arm (`--strategy per-row`) inventories **every** collection's rows first, then fills
each collection group batched — one call per split piece covering every row, every reply element
keyed by its row id (ADR 0054). Where the per-group anchor exists to keep one list's pieces from
disagreeing on the row count, per-row exists for a corpus whose lists must not mix at all:
several systems **and** several priced line items, each list's rows kept apart by construction
rather than by partitioning. The inventory is one whole-schema call — every collection's roster
in one pass — and its reply is the only place a row count is ever decided.

Pick per-row when the schema has collection groups whose rows must not leak into each other, or
when a per-group run has failed on a merge and you want the row count decided once for every
list, not only for the partitioned one. Pick per-group when lists are few and the schema fits —
per-row pays for its inventory even when a list would have fit one call.

The cost is bounded and stated before the run: **one inventory call plus one call per split
piece** (the same split `ribo schema inspect` reports), multiplied by the retries like any call.
The instance cap is the same ceiling the per-group anchor enforces — an inventory that finds more
rows than the cap allows refuses the case with the cap and the count named — and the inventory
call itself retries under the run's retry budget, so one malformed roster does not fail the case.
Singletons and loose top-level leaves make one call per piece, exactly as the per-instance fill
has always handled them. Ladders work like any other arm's — `--strategy per-row,per-group` runs
per-group only when per-row fails terminally — and a per-row arm's record carries its own
identity key, distinct from every other strategy's.

## Planned arms and record identity

A `planned` arm executes a reviewed semantic plan ([Planning and authoring](/cli/planning)) and is
estimated, scored and persisted like any other arm. Two usage refusals fence the strategy, both
before any work starts: **planned without `--plan`** is refused — the strategy has nothing to
execute — and **`--plan` without a planned rung** is refused — an ordinary arm must not inherit a
plan's identity silently.

After the usage check, the plan is judged against the corpus schema in a fixed order, each refusal
leaving no report and no records: a **stale** plan (field membership drifted) is refused first,
naming the added and removed leaves and the `--update` fix; then a plan that cannot be built into
calls at all under the run's split caps is refused with the construction error. Both are exit 2
before preflight, transcription, spend or chat. Fingerprint-only drift — the schema's bytes
changed, its field membership did not — prints one note and the run continues.

What is different about a planned record is identity: the record's optional
`settings.planFingerprint` names the exact plan the arm executed, derived by the runner from the
parsed plan — it is computed from the plan's own content alone (its version, its field paths, its
pieces), so it is stable under schema key reorder and byte churn that leaves membership alone. The
field is **additive at record version 1**: old records and new records share one version, records
from planned and unplanned arms line up in the same directory, and both read back under the same
schema. An older reader validates v1 settings strictly, so it refuses a planned record's unknown
key rather than silently treating two different layouts as the same run; unplanned records read as
before.

## `compare`

`ribo compare <a> <b>` reads exactly the two record files it is named — no corpus, no schema, no
re-scoring — and lines them up:

- **Axes** — the identity fields that differ: `backend`, `model`, `settings`, `fingerprint`. A
  difference is reported, never refused and never silently equated; the axes are the reader's
  first question ("did I actually change only one thing?"). A planned and an unplanned arm of the
  same corpus therefore differ on the `settings` axis — one carries `planFingerprint`, the other
  does not — and `compare` reports that difference as a finding, exactly like any other settings
  difference.
- **The leaf intersection** — leaves align on the intersection of the two records' leaf sets, with
  each side's exclusion counts printed, so a reader sees how much of each side the comparison did
  not cover. No shared leaf, or — under the corpus override — no shared case, is a could-not-run
  refusal: an empty comparison dressed as a result would hide it.
- **The differences** — per leaf, per case, every cell pair whose verdict changed, with both
  sides' values behind it. Two `correct` cells with different phrasing agree; the verdict is the
  entry rule. A collection cell's verdicts are its rows': the difference line shows the row
  counts — matched, wrong, extra, missing — beside the verdicts.
- **The contract gate** — two records written under different record contract versions are
  refused, naming both versions and the fix: re-run the older arm's `ribo eval` so both records
  carry the current contract version. The `--json` report carries its own version, moved when
  the record's cell and total shapes moved.

Two records from **different corpora** (the corpus fingerprint covers the cases — each case's
input and expected answers) are refused unless `--allow-corpus-mismatch` is passed, and the
override is recorded in the report whether or not the fingerprints turned out to match — it
records what the caller asserted.

Exit codes: **0** — the comparison was computed (a difference is a finding, never a failure);
**2** — could not run.

### Comparing across a corpus edit

The refusal above turns on the **corpus fingerprint**, and the fingerprint covers exactly: each
case's id; the case's declared inputs in order — each input contributing its file name, its kind,
and a digest of the file's bytes; the case's expected entries and its defaults; and the
corpus-wide effective `markCaptures` policy. Changing any of those — an edited expectation, a
different input file, a re-ordered inputs list, a flipped marker policy — changes the corpus
fingerprint, and the pair is refused without `--allow-corpus-mismatch`. The expected entries are
hashed whole: a proposal's provenance and an entry's review state are covered too, because review
state decides which cells are judged and provenance decides how the totals may be read (ADR 0049).

Just as exactly, these leave the corpus fingerprint alone and never cause that refusal: the
capture metadata beside a document's bytes (`capturedAt`, `pageCount`), the schema document, the
prompt instructions and every other manifest field, and reformatting the corpus's JSON files —
the fingerprint hashes parsed values, not bytes. A schema edit is still visible: it moves the
record's own `fingerprint`, which `compare` reports as an axis rather than a refusal.

The clean fix for a covered edit is to re-run the baseline on the edited corpus, so both records
measure the same questions. `--allow-corpus-mismatch` compares what the two records share and
records the override in the report; a score change read across a corpus edit mixes the edit with
the run, and attributes both to whichever axis you thought you had changed.
