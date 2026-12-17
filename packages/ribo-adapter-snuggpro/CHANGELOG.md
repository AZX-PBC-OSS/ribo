# @azx/ribo-adapter-snuggpro

## 0.2.0

### Minor Changes

- 85e3505: Follow @azx/ribo-core's renames: `Recording` is now `AudioCapture`, `recordingSchema` is now `audioCaptureSchema` (and `baseRecordingSchema` is now `baseAudioCaptureSchema`), and `ChatRequest.response_format` is now `ChatRequest.responseFormat`. The wire schema types that model Snugg Pro's JSON keep their snake_case spelling, and persisted data is unchanged.
- 1683bf9: The package publishes its extraction schema as a JSON Schema document at the new subpath
  `@azx/ribo-adapter-snuggpro/extraction.schema.json` (OpenAPI 3.0 form — `nullable: true`, the
  dialect `@azx/ribo-cli`'s `ribo schema inspect` takes). The file is generated during the
  package's own build from `snuggExtractionSchema` with
  `z.toJSONSchema(schema, { target: "openapi-3.0" })` — the zod module stays the single source of
  truth and the file is never hand-edited. A round-trip test
  (`acceptance/schema-artifact-round-trip.test.ts`) guards the artifact: it asserts the generated
  file and the live zod schema produce one identical `inspectSchema` report, and is the guard to
  run on any zod bump (ADR 0039).
- 694ec54: **zod 4.4.3 → 4.6.7**, for a high-severity advisory (CVE-2023-54404) that affects every version before
  4.6.6: validating a very large invalid array could exhaust memory. `@azx/ribo-ui-react` peers on zod,
  so upgrade your own copy to 4.6.7 with it.

  - The JSON Schema sent to the model now writes a nullable plain value as `type: ["string", "null"]`
    instead of an `anyOf`. The meaning is the same and the schema is smaller, but the request bytes
    change, so cached extractions keyed on the schema are recomputed.
  - `classifyPhase` and `classifyWrappedPhase` read both forms.
  - `ribo schema inspect` and the corpus loader refuse the new form by name, as they do the old one; both
    still take OpenAPI 3.0 documents, with `nullable: true`.
  - Timestamps must include seconds. Ribo always writes them, but a hand-written `capturedAt` such as
    `2026-01-01T06:15Z` in a corpus case is now rejected.

### Patch Changes

- dc5cd1c: `inspectSchema` no longer counts a row unit's own `sourceSpan` citation as a schema field: under row granularity the report's leaf count and guidance coverage now cover the real fields only, matching core's own field notion. The row-citation key is core's exported `ROW_SOURCE_SPAN_KEY`, dropped only on a row unit where core skips it, so a leaf field that happens to be named `sourceSpan` still counts. The adapter's entry covers the schema-artifact round-trip test's explicit timeout — no runtime change.
- d1683dc: A corpus case now declares its input files as a non-empty, ordered `inputs` list (each entry
  `{ file, kind }`, with a `capture` block on a document entry), joined into one text by core's
  transcript combiner and extracted once against the corpus's schema. **This is a breaking corpus
  format migration**: the old case-level `kind` with its implied single `input.txt`/`input.pdf` is
  refused, not auto-migrated, and every case must declare `inputs`. Capture markers
  (`===== CAPTURE seq:N kind:K id:I =====`) are prefixed to every input by default — one-input
  cases included — which changes the model-facing text and the corpus fingerprint of every
  migrated corpus; set `"combine": { "markCaptures": false }` in `manifest.json` (the option lives
  there, never on the CLI, because it changes what the model reads and so is corpus identity) to
  join with a single space and no markers. The corpus fingerprint now covers every input's bytes
  in list order plus the effective `markCaptures`, so reordering inputs or flipping the option
  stales a record. `ribo corpus text --json` emits contract version 2 with `{ caseId, text }`
  entries — a mixed-kind case has no singular kind — and the multi-case headers dropped the
  parenthesized kind for the same reason. The Snugg acceptance corpus is migrated to the new
  shape (its published adapter API is unchanged).
- a39efc5: `presenceNarrowedExtractor`'s fill phase now honours the same split caps the per-group strategy honours. It previously sent exactly one value-extraction call per group with present leaves, however large the group's narrowed schema — so under a byte-capped route (the Helix vendor cap of 32,768 serialized characters on the real Snugg Pro schema) it could send an over-cap call the per-group path would have partitioned, and the route refused it. The fill now narrows first and then splits each group's narrowed schema through the same `splitExtractionSchema` the per-group plan partitions with: `presenceFillPhase` (and the preset, which forwards it) takes `maxNullableUnionsPerGroup` (same default, `MAX_NULLABLE_UNIONS_PER_CALL`) and `maxSerializedCharsPerGroup` (same pass-through, off when absent). One fill item per piece, so a failed piece nulls only its own leaves under `onItemFailure: "skip"`, and a collection group's pieces zip back by instance index — presence still decides which leaves, never how many instances. Narrowing runs before the split, so a group with few present leaves still costs one call.

  `ribo schema inspect`'s `presenceNarrowedAtMost` moves with the fix: it is now the group count (presence, one call per group always) plus the split's own grouped-piece count under the reported caps — the all-present worst case the agreement test pins, partition included — instead of the old `2 × groupCount`. The JSON contract's shape is unchanged, so `contractVersion` stays at 3.

  The adapter's entry covers its new presence-narrowed cap test against the real schema and vendor cap — no runtime change.

- c8c5461: The acceptance tree's CLI-backed transport now lives in `@azx/ribo-cli`, which publishes it; this package's acceptance code imports it from there. The `ajv` devDependency leaves with the file — nothing in this package's tree imports `ajv` by value any more. No runtime change: the package ships only `dist`.
- 5ee37d5: The write-endpoint table picks up the vendor's new optional `archivedLostReason` parameter on the stage update endpoint.
- 34526b4: Refresh the Snugg Pro endpoint table from the live vendor spec: the report upsert now accepts `pageThermostatAuthorization`, `titleThermostatAuthorization`, `pageThermostatAuthorizationSigned` and `titleThermostatAuthorizationSigned`. The extraction schema is unchanged, so nothing new is sent unless a host supplies those values.
- d035300: The write-endpoint table picks up the vendor's new optional `electricUtilityProviderNameImproved` and `utilityPriceElectricityImproved` parameters on the utilities endpoint.
- Updated dependencies [b6ee8e9]
- Updated dependencies [3d6c1a7]
- Updated dependencies [e49c689]
- Updated dependencies [6fb69fe]
- Updated dependencies [4ab1be8]
- Updated dependencies [8606411]
- Updated dependencies [91b9d05]
- Updated dependencies [5302513]
- Updated dependencies [13616f9]
- Updated dependencies [d675ad3]
- Updated dependencies [a39efc5]
- Updated dependencies [85e3505]
- Updated dependencies [c8c5461]
- Updated dependencies [68dc184]
- Updated dependencies [a258472]
- Updated dependencies [e76e1db]
- Updated dependencies [694ec54]
  - @azx/ribo-core@0.2.0

## 0.1.0

### Minor Changes

- 7fba323: First release.

### Patch Changes

- Updated dependencies [7fba323]
- Updated dependencies [48c0647]
- Updated dependencies [c6e52d8]
  - @azx/ribo-core@0.1.0
