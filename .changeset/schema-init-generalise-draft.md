---
"@azx/ribo-cli": patch
---

`ribo schema init`'s initial request states how many samples were loaded in total and how many the
draft reads — with `--draft-from`, the drafting samples are named representatives of the larger set
of documents of the same kind — and asks for fields and groups that describe what any document of
this kind reports rather than the vendor, tool, template or layout of one sample, with descriptions
that never mention sample counts or name a specific sample. The evidence rule is unchanged: every
leaf still quotes a verbatim phrase from a drafting sample. The authoring docs replace "keep the
drafted schema whole" with fit-driven revision guidance: do not drop a leaf because it is expensive
to label, but do revise a draft that does not fit the documents (merge vendor- or tool-specific
groups, remove leaves only one sample could ever answer, rename for the general case) and run
`ribo corpus propose` again; the docs also advise drafting from a varied set of samples.
