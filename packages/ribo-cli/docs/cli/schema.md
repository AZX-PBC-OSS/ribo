# Writing a schema for ribo

Every `ribo` command reads the same input: a JSON Schema document in **OpenAPI 3.0 form**. The CLI
converts it with zod's own importer — `z.fromJSONSchema(document, { defaultTarget: "openapi-3.0" })` —
so there is one implementation of the dialect, and it is not ribo's. If you keep your schema in
zod, the matching exporter is `z.toJSONSchema(schema, { target: "openapi-3.0" })`, and
[From a Schema](/guide/from-a-schema) is the guide for that side of the fence.

## Nullability: `"nullable": true`, never the draft-2020 forms

Write a leaf that may hold no value as `"nullable": true`:

```json
{ "type": "number", "description": "The year the home was built.", "nullable": true }
```

The draft-2020-12 spellings are refused, both of them:

- `anyOf` with a `null` arm is refused **loudly, by name**, before conversion — nullability is the
  one rendering that shifts between schema dialects, and a document that speaks the wrong one is
  never silently converted.
- `type: ["number", "null"]` converts, but to a union — and a union is not a leaf kind the field
  inventory can walk, so the document is refused as unwalkable with the union named.

Either way the fix is the same: rewrite the leaf as `"nullable": true`.

## Groups and leaves

The CLI's whole vocabulary is two shapes:

- A **leaf** is a scalar field: `string`, `number`, `boolean`, an `enum`, or a `const` literal.
- A **group** is a top-level object (or a top-level array of objects) holding leaves.

```json
{
  "type": "object",
  "properties": {
    "heating": {
      "type": "object",
      "description": "The home's heating system.",
      "properties": {
        "fuel": {
          "type": "string",
          "enum": ["gas", "oil", "electric", "heat-pump"],
          "description": "The heating fuel."
        }
      },
      "required": ["fuel"]
    }
  },
  "required": ["heating"]
}
```

Groups are the unit ribo splits calls over, so they are a modelling decision: one group per subject
the document talks about. A schema whose top-level keys are **all** groups takes the grouped split
path; a single loose top-level leaf sends the whole schema down the flat path, one call carrying
everything. The report's `keys` and `split path` lines state which you got.

## Collections: arrays of objects

An array of objects is a collection — one entry per thing the document mentions. The inventory
addresses a collection's leaf once, at its element-relative path: `upgrades.measure`, not
`upgrades[0].measure`. An array of scalars is not a supported shape; the walk refuses it, naming
the path.

### Writing a row description

The description on the array's **element object** is the row definition — the one text the
proposer, every extraction strategy and the reviewer all read for what one row is. State three
things in it: what one row is, what makes a second row separate, and what is excluded. A good
one:

```json
{
  "upgrades": {
    "type": "array",
    "description": "The measures the scope of work covers.",
    "items": {
      "type": "object",
      "description": "One installed measure included in the scope of work. A separate row per measure the scope names; a measure is separate when it has its own location or its own cost. Totals, subtotals, summary lines, and components that belong to a measure already listed (a unit and its matching air handler) are not rows.",
      "properties": {
        "measure": { "type": "string", "description": "The measure named in the scope." }
      },
      "required": ["measure"]
    }
  }
}
```

A collection whose items carry no description is a schema defect `schema inspect` flags: the
extraction strategies each decide what a row is, and the score measures that decision instead of
the document. The report's `collections` list (report contract version 7) names every collection
with its row description, or `null` where the items description is missing.

## Enums

`"enum": [...]` constrains a leaf to a closed set. The scorer matches an enum answer against the
members the schema declares — never a hand-kept list — and an expectation naming no member the
schema declares is `unscorable`, not quietly wrong.

## Dates: `"format": "date"`

A string leaf may declare `"format": "date"` — the leaf holds a calendar date. The extraction
schema then expects ISO dates from the model, and the eval scorer compares two values as
calendar dates: `5/13/26`, `24/04/2026` (read in the corpus manifest's declared order) and
`Jun 12, 2026` are all the same answer as `2026-05-13` when they name the same day. The exact
forms, the two-digit-year rule and the fallback are on
[Scoring and comparing runs](/cli/scoring). A plain string leaf never date-folds.

## `description` is the model's field guidance

A leaf's `description` is not documentation for humans alone: it is the guidance the extraction
prompt carries for that field. Write it as an instruction to the reader of the document — what the
field means and where in the text to find it — not as a type restatement. `schema inspect`'s
**guidance coverage** line counts the fields carrying one.

Two rules follow:

- A description that asks the model to **reformat** ("as YYYY-MM-DD", "in lowercase") is a
  **reformat finding**: the answer should arrive as the source stated it, because review and the
  span check read the source's own words. State the format you accept in review instead.
- A description on a wrapper counts. A leaf that is absent from `required`, nullable, and
  described keeps its description whichever wrapper carries the text.

## `required` — and why leaving a leaf out is fine

`required` lists the properties that must be present in the JSON document. A leaf left out of it
converts to an _optional_ field — ribo's "may not have been said" state — which is the natural
state of an extraction field: the model answers it when the document says it and stays silent when
it does not. Requiring every leaf asks the model to fill every field of every document, including
the ones the document never mentioned. Require what every input genuinely carries; leave the rest
out.

## What `schema inspect`'s report lines mean

`ribo schema inspect` renders the same report for humans or as `--json`; the lines are:

- **schema fingerprint** — SHA-256 over the document's canonical JSON; two documents with the same
  fingerprint are the same schema.
- **fields** — the schema-field count, one per field (provenance envelopes are unwrapped before
  counting, so an enveloped schema is not inflated by its envelope members).
- **groups / split path / call shape** — the top-level keys by kind, whether the grouped or flat
  split applies (and why), and the call shape `schemaExtractor` would select.
- **whole / worst piece / pieces** — the serialized size, nesting depth and nullable-union counts,
  for the whole schema and per piece the split produces; the worst piece is what a provider's
  schema-size ceiling bites first.
- **split caps** — the caps the partition was computed under: the nullable-union cap and the byte
  cap (off unless `--max-serialized-chars-per-group` sets one).
- **single-shot / per-group / per-row / presence-narrowed / consensus / retry budget** — the call counts per
  attempt each strategy costs, read off the same call model the spend estimate reads. The
  per-group count includes one inventory call for each collection group the split cuts across
  more than one piece — the eval arm anchors every such group on a schema-driven inventory pass
  whose row list the pieces share, so the rows stay aligned, and the inventory call is part of
  what the run spends. The per-row count is **one whole-schema inventory call plus one call per
  split piece**: the strategy inventories every collection's rows once, then fills every
  collection group's pieces batched (one call per piece covering every row, each reply element
  keyed by its row id), while singletons and loose leaves make one call per piece as the fill
  phase always handled them. Since report
  contract version 5, a count that is not a number is never a bare "unavailable": every unavailable
  count states the reason beside it, in the JSON report as a paired `*Reason` field and in the
  human rendering after an em dash. Single-shot is unavailable when the schema takes the per-group
  shape instead, and the reason names which condition excluded it, with the measured value and the
  limit: the whole schema's nullable unions over the cap (`--max-nullable-unions-per-group`, default
  16), its serialized characters over a supplied byte cap (`--max-serialized-chars-per-group`), or
  the schema carrying forced partitions. That is a shape fact, not a missing bound —
  `ribo eval --strategy single-shot` still sends one call per attempt on a per-group schema; it is
  the schema's single-shot classification that is unavailable. A count of "unavailable" is the
  model's own answer, never a zero. Only `presence-narrowed` needs every leaf inside a group at `"leaf"` provenance granularity — see
  [Which strategies need leaf granularity](#which-strategies-need-leaf-granularity); the others
  run a schema with top-level scalars or looser granularity as-is.
- **guidance coverage** — described fields over walked fields. Anything short of full coverage is
  fields the model reads unguided.
- **collection row descriptions** — every collection with the row rule its items description
  states; a collection with no items description is flagged, because it leaves the row undefined
  to every reader (see [Writing a row description](#writing-a-row-description) above).
- **reformat findings** — one per field whose description asks for reformatting (see above).
- **granularity violations** — groups not derived at leaf provenance granularity, with the
  granularity each appears derived at. What that means and when to act on it:
  [Granularity violations](#granularity-violations) below.
- **not visible in the input** — the construct classes a document can never carry: zod
  refinements and zod transforms. Always listed, never detected — if the source schema had them,
  they exist only in your zod copy.
- **refusal** — the refusal constructing the extraction would raise, carried as a finding in the
  report, not a failure. Exit codes are unaffected by it.
- **threshold** — one row per supplied `--max-depth` / `--max-piece-chars`, each naming the layout
  whose measurement it judged. The full row contract is pinned in
  [Threshold rows](#threshold-rows) below.

## Threshold rows

Since report contract version 4 (`contractVersion: 4`), every threshold row names the **layout** it
judged, and a report computed without `--plan` is unchanged by that contract: it keeps the
rule-based measurements and the rows read exactly as they did before planning existed. Version 5
(`contractVersion: 5`), which pairs the call-count reasons with their null counts, left these rows
unchanged too.

Three layouts exist, and the measure selects between them:

- **depth is `shared`.** The whole schema's nesting depth is one number, the same under a rule-based
  split and a planned one, so a `--max-depth` row is always judged at the `shared` layout and names
  no piece.
- **piece-character rows are `rule-based` or `planned`.** Without `--plan`, `--max-piece-chars`
  judges the worst rule-based piece. With `--plan`, it judges the worst **actual planned packed
  call** — the real layout the plan produces under the split caps, not the rule-based worst piece.

A semantic piece the packer splits across several calls is named precisely: the row's piece is
`<piece name> — call <i> of <n>`, one-based — the first call is call 1 of n, and a piece that fits
one call is named without the suffix.

The two outcomes are never conflated:

- a **judged breach** is exit 1, and the full report is still on stdout — the measurement ran, and
  the number is the finding;
- an **unbuildable planned layout** is a could-not-run fault — exit 2, no report, stdout empty —
  whether or not `--max-piece-chars` was supplied. If the plan cannot be built into calls at all,
  there is no measurement to report, with or without a threshold.

## Granularity violations

The **granularity violations** list names every group of the schema that is not derived at
`"leaf"` provenance granularity, with the granularity the group appears derived at — `"row"` or
`"none"`. Provenance granularity is the unit a group's `sourceSpan` citations attach to: one span
per leaf (`"leaf"`), one span per row of a wide table (`"row"`), or no spans at all (`"none"`).
The judging combinators (`consensusExtractor`, `validateExtractor`) refuse a group that is not at
`"leaf"` granularity: they judge a result by walking per-leaf envelopes, and a `"row"` or
`"none"` group has none to walk.

Over a JSON Schema document every group reports `"none"`, always — the document form cannot carry
provenance envelopes at all. Read the list as "what this document cannot express", not as a
defect to fix in the JSON: there is nothing to act on while the schema stays a document. Inspect's
human-readable output reflects that: when every group reports `"none"` — the document case — it
prints one line saying provenance granularity does not apply to a JSON Schema document (the
document form carries no envelopes) and that only the presence-narrowed eval strategy needs leaf
granularity, instead of a violation count and a per-group list. A `"row"` entry, or a mix of
granularities, is still listed group by group. Act when
the same schema is also authored in zod for the library side — deriving it with `enveloped()`
leaves every group at the default `"leaf"` granularity, which is what clears the list. A `"row"`
entry is different: a row derivation is a deliberate choice (a wide table, where per-cell
citations are a fabrication risk), and it means that group cannot take part in leaf-granularity
judging — the trade the choice was made for.

### Which strategies need leaf granularity

Only one eval strategy needs every leaf inside a group derived at `"leaf"` provenance
granularity: **`presence-narrowed`**. It asks for one verbatim span per leaf, so every leaf it
extracts must sit inside a group (a top-level object or collection) and carry its own envelope —
and a schema with a top-level scalar leaf, or a group at `"row"` or `"none"` granularity, is
refused before any call, with the offending group named. The fix is in the schema: wrap the
scalar in an object group, or derive the group at `"leaf"` granularity. The other strategies —
`single-shot`, `per-group` and `planned` — speak the derivation's own shape and can run such a
schema as-is: a top-level scalar rides the flat or unwrapped portion of the split, so `ribo
eval --strategy single-shot` never refuses a schema `schema init` drafted.

## What cannot be converted

A document `z.fromJSONSchema` cannot convert is a could-not-run fault (exit 2), with the
converter's own message naming the construct. Rewrite the construct out of the document — or keep
the schema in zod and use the library directly, per [From a Schema](/guide/from-a-schema).
