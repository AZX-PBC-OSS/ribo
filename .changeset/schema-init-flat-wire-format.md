---
"@azx/ribo-cli": minor
---

`ribo schema init` drafts in a flat wire format: the model writes two lists — `groups` (each a
path and a description; the root group's path is empty; a collection group's path ends in `[]`
and its description is the row rule) and `fields` (each a full dotted path with its kind,
description, evidence and the `optional`, `format`, `freeText` and `enum` marks) — and code
assembles the declaration tree from them, naming every assembly problem into the repair loop.
The nested reply format miscounted closing braces in real trials and its schema was refused by
strict structured-output modes; the flat wire schema is strict-compatible (no `oneOf`, no
`$ref`, no top-level `$schema`, every object closed with all properties required, optional
members as type unions with null).

The `claude-cli` and `codex-cli` backends now pass a request's JSON Schema natively — claude
via `--output-format json --json-schema` (reading `structured_output` from the envelope, a
structured-output failure subtype counting as a rejected reply), codex via `--output-schema`
pointing at a per-call temp file — and fall back to the prompt-described contract for that
call when a CLI refuses the schema itself. What each backend enforces is documented in the CLI
docs ([ADR 0060](../docs/adr/0060-schema-init-drafts-in-a-flat-wire-format-and-the-cli-backends-pass-the-schema-natively.md)).
