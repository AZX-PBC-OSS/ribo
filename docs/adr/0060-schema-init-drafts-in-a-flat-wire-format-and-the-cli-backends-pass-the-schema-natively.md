# 0060. Schema init drafts in a flat wire format, and the CLI backends pass the schema natively

Status: Accepted
Date: 2026-12-01

## Context

`ribo schema init` asked the model for a nested declaration tree — objects with ordered
`properties` arrays of `{name, node}`, collections with object items, a discriminated node
union. In a real reproduction with three sample documents on Haiku via the claude CLI, one of
five drafts failed and the other four needed four or five CLI calls. Every saved rejected reply
broke the same way: one surplus closing brace where a nested collection ends. A model counting
closers across a deeply nested tree miscounts; the wire format made the failure mode.

The nested schema was also not strict-compatible: the node union rendered as `oneOf` with `$ref`
recursion. Probes of the CLIs' native schema flags with that schema: `codex exec
--output-schema <file>` is real strict mode but refuses it ("oneOf is not supported for strict
schemas" at the node union); `claude -p --output-format json --json-schema <schema>` refuses the
`"$schema"` draft-2020-12 key, and without it validates the reply after the fact (a
StructuredOutput tool, up to the CLI's own internal attempts; the result rides the JSON
envelope's `structured_output` field, and an exhausted attempt reports the failure subtype
`error_max_structured_output_retries`) rather than constraining generation. The HTTP backend
already sent the schema with `strict: true`, which a strict OpenAI-compatible endpoint would
also refuse for the same `oneOf`.

## Decision

The draft travels in a **flat wire format**: the model writes two lists — `groups` (each a path
and a description; the root group's path is the empty string; a collection group's final
segment ends in `[]` and its description is the row rule) and `fields` (each a full dotted path
such as `equipment[].indoorModelNumber`, with its kind, description, evidence and the
`optional`, `format`, `freeText` and `enum` marks, sent as null when absent). Code assembles
the existing declaration tree from the lists — preserving declaration order, a sub-group
sitting where the first field beneath it sits — so validation, evidence checks, scaffolding and
freeText handling downstream are unchanged. Assembly problems (a field whose parent group is
undeclared, duplicate paths, a path that is both a group and a field, an empty group, a
malformed path segment) are named into the existing repair loop.

The wire JSON Schema is strict-compatible: no `oneOf`, no `$ref` recursion, no top-level
`$schema`, every object closed with all properties required, and the members the parser treats
as optional carried as type unions with null.

The CLI backends stop describing the schema only in words: a request with a `json_schema`
response format passes the schema natively — claude via `--output-format json --json-schema`
(the schema without any `$schema` key), reading `structured_output` from the envelope and
treating a structured-output failure subtype as a rejected reply for the existing shape loop;
codex via `--output-schema` pointing at a temporary file written per call. When a CLI refuses
the schema itself (codex's `invalid_json_schema`, claude's "not a valid JSON Schema"), the
transport falls back to the prompt-described contract for that call rather than failing — eval
and other callers whose schemas are not strict-compatible keep working. The prompt still states
the contract in words in both paths.

## Consequences

- The model writes shallow JSON; the surplus-closing-brace failure mode and the four-or-five
  CLI calls it provoked are the format's problem to prevent, not the retry loop's to absorb.
- A collection group carries one description, so the collection node and its items object
  share the row rule (ADR 0057's rule, stated once instead of twice).
- Strict endpoints can enforce the draft's shape instead of merely being asked to; the CLI
  backends' enforcement is now per-backend and stated in the CLI docs.
- Schemas from other callers that strict modes refuse (unions in eval's extraction schemas,
  for instance) still run, at the cost of one refused invocation per call before the fallback.
