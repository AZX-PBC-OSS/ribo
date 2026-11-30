# 0058. A date compares as a date and free text is judged on presence only

Status: Accepted
Date: 2026-11-30

## Context

A real trial over HVAC quote cases scored every case and put the disagreement somewhere
readable. Reading the wrong cells: a large share were not disagreements at all. The corpus wrote
expected dates the way the document spells them (`5/13/26`, `24/04/2026`, `Jun 12, 2026`) while
the extractor wrote ISO dates; sentence-valued leaves ("who pays") never matched word for word.
Both are correct answers scored wrong — and both were known classes the design had deliberately
left out of the bridge, which folds only case, whitespace, punctuation and numbers.

Two forces collide. Fuzzy matching — synonyms, stemming, embedding similarity — would sweep these
up, but a fold the corpus cannot predict is a fold that hides a real difference: the reviewer
stops seeing what the model actually said. Doing nothing keeps a standing tax on every run over
date-bearing and sentence-bearing schemas.

## Decision

Both classes become **declared**, never inferred:

- **The date fold.** A string leaf whose schema declares `format: "date"` compares values as
  calendar dates, under a fixed, documented set of forms: ISO `YYYY-MM-DD`; English month names,
  full or three-letter, either side of the day; and slash numeric `M/D/Y` read in the order the
  corpus manifest declares (`scoring.dateOrder`, default `month-first`). A two-digit year follows
  a fixed pivot (`00`–`68` → 2000s, `69`–`99` → 1900s). Calendar validity is checked by
  arithmetic — month lengths and leap years — never `Date.parse`, whose acceptance is
  implementation-defined. Two values naming the same date are the same answer; a value that
  parses under no form falls back to the plain folds. A leaf without the format never date-folds.
  The leaf inventory carries the format through (`LeafInventoryEntry.format`), so the scorer
  reads the schema's own declaration and nothing else.
- **Free text is presence only.** The manifest's `scoring.freeText` lists the leaves judged on
  presence: a value where one is expected is `answered` — a new verdict, never `wrong` — a
  missing value is `missed`, a value where absence is expected is `hallucinated`. Free-text
  judgements count in their own `freeText` total, in judged and answered and the answer rate,
  and in **no** accuracy numerator or denominator: an answer that was never compared to wording
  cannot read as a correct one. Collections align their rows by presence, not wording.

Schema init drafts both declarations: its prompt asks for `format: "date"` on calendar-date
leaves and `freeText: true` on sentence-valued leaves, the rendered schema carries the OpenAPI
format, and the scaffolded manifest lists exactly the marked paths. Code infers neither mark
from wording.

Both declarations are scoring rules, so a manifest block that declares anything joins the run
fingerprint: two runs whose judging rules differ are different measurements. Record contract
version 4 carries the new verdicts, cell member and total; the comparison report, which embeds
those shapes, moves to version 3.

## Consequences

- The wrong cells a trial reports are the ones a reviewer must read: formatting differences
  leave the wrong column, and free-text leaves report presence where presence is the claim.
- The declared forms are closed. A date written in a form outside them (a spelled ordinal, a
  non-English month name) compares as a string and scores wrong; the corpus can write it as an
  alternative instead, which stays the honest path.
- Accuracy figures are not comparable across a manifest that gains or loses a scoring block —
  the fingerprint says so, and `compare` reports the axis.
- Fuzzy sentence matching stays out. If a future ticket wants it, it must be declared per leaf
  and reasoned about in its own ADR; this one's mechanism does not quietly grow into it.
