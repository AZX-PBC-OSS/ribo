# 0056. A no-match text search confirms a proposed absence

Status: Accepted
Date: 2026-12-05

## Context

A real trial left dozens of proposed absences pending, because whole-case
`--confirm` refuses every one of them: a claim of silence has no quote to
re-verify, so the confirm has no evidence to stand on and pushes the decision
to the reviewer leaf by leaf. The reviewer — in that trial, an agent — did not
have a practical way to work through them, so they stayed pending, and the
headline rate quietly excluded them.

The refusal was right about the danger — the trial's one false "absent"
(`ahri_number`, proposed absent although the case text contains it) is exactly
what blind confirmation would have accepted — and useless as a bulk pass:
without a check the confirm can do on its own, an absence backlog never
shrinks.

## Decision

A whole-case confirm also confirms a proposed absence when a **fixed,
mechanical search** of the case's texts finds no line mentioning the leaf. The
search looks for the leaf's path segments plus the distinctive words of its
schema description — whole-word, case-insensitive, line by line, through the
same per-input texts every other check reads. No model call is made; the rule
is fixed and documented, so the same confirm run twice answers the same way.

Any matching line keeps the absence pending. The confirm's report lists every
entry it left pending — a contradicted absence or a non-literal value — with
the proposal and a few best-matching lines (ranked by distinct terms matched),
each attributed to its capture and page, so the reviewer decides per leaf with
the evidence in front of them instead of re-reading whole inputs.

### Why a no-match search is enough

A proposed absence claims the case says nothing about a leaf. That claim has
two failure modes: the text mentions the leaf and the model missed it, or the
text does not mention it and the model is right. The search cannot prove the
second — but it can refute the first, and it refutes it in the dangerous
direction only. When no line mentions the leaf's own name or the schema's own
words for it, the cheapest available evidence — the same text the value
proposals ground in — agrees with the claim, and holding the entry for a human
anyway would spend a reviewer's attention confirming what the corpus's own
text already states. The reviewer's per-leaf `--mark-absent` remains for
anything the search is unsure of, and the run record's accepted-unchanged
classification keeps counting what the model proposed and the pipeline
accepted.

### What it cannot catch

The search is word-based, so it confirms an absence the text contradicts only
in the words the schema and the path supply. A value recorded under a synonym
("installed on" for a `service.date`), a misspelling, or a date written without
its field's name finds no line, and a wrong "absent" sails through to
accepted-unchanged. The rule is a bulk pass over the obvious cases, not a
judge; that is why the residue the search does find is listed with its lines
rather than decided, and why the docs tell the reviewer — human or agent — to
read them before deciding. A model-based check was rejected: it would make the
free, offline review path cost a call, and it would make the confirm's answer
depend on which model answered.

Two contracts change with it:

- the **review documents** move to contract version 2: a left-pending entry in
  the decision report carries its proposal and the search's evidence lines;
- the **run record** moves to contract version 3: an optional `provisional`
  figure — the accuracy over all a blanket acceptance of every pending
  proposal would give — sits beside the reviewed totals, written only when the
  corpus holds pending proposals, so a fully reviewed corpus's records stay
  byte-identical to a v2 record's output bar the version itself.
