---
"@azx/ribo-cli": minor
"@azx/ribo-core": minor
---

A string leaf whose schema declares `format: "date"` compares as a calendar date in eval: ISO
dates, English month-name forms and slash numeric dates — read in the order the corpus
manifest's new `scoring.dateOrder` declares, `month-first` by default — that name the same day
are the same answer, and an unparseable value falls back to the plain string fold. The corpus
manifest's new `scoring.freeText` list declares sentence-valued leaves judged on presence only:
a value where one is expected is the new `answered` verdict, never `wrong`, and free-text
judgements count in their own `freeText` total while entering neither accuracy. Schema init's
drafting language gains `format: "date"` and `freeText` marks, renders the OpenAPI format, and
scaffolds the manifest's free-text list. The run record contract bumps to version 4 for the new
verdicts, cell member and total, and the compare report to version 3 with it; a scoring block
that declares anything joins the run fingerprint.
