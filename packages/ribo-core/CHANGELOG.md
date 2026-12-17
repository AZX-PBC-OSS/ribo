# @azx/ribo-core

## 0.2.0

### Minor Changes

- b6ee8e9: A collection's items description — the row rule on the array's element object — survives every
  rebuild on the way to a chat call: the shape tree's derivation, `enveloped()`, `projectTarget`
  (leaf-narrowed and singleton), every split partition path and the batched-fill response keep the
  array's and the element's descriptions instead of dropping them. Under `fieldDescriptions:
"prompt"` the guidance block gains a collection-rows section rendering each described
  collection's rule, while the wire schema stays stripped (ADR 0030's pairing, unchanged). The
  schema-driven inventory prefers the element description for its per-group row lines, and the
  presence phase's walked groups carry the row rule into the presence prompt. A new
  `walkCollectionRows` barrel export lists every collection (nested included) with its row
  description.
- 3d6c1a7: The per-group anchor's inventory provider is group-scoped: the `anchorInventory.inventory` callback now receives the anchored group's key, and `schemaInventory` takes a `groups` option that narrows the roster to named collection groups (one-group narrowings get a per-group wire name, `…-<group>-inventory`), so each anchored group's inventory call lists only its own collection's rows. `perGroupPlan`'s plan reports its anchored groups, and a new `perGroupCallCount(plan)` owns the call arithmetic — one per piece plus one inventory call per anchored partitioned collection group.
- e49c689: Execute reviewed nested schema plans through `plannedExtractor`, expose their model-free `plannedPerGroupPlan` compilation, and add an opt-in grouped same-key merge seam while preserving the legacy shallow default.
- 4ab1be8: New `schemaInventory` builds a schema-driven inventory and fill instructions from an extraction
  target alone, so instance-fill runs without a host adapter: a zod roster schema keyed by exactly
  the target's collection groups (current/not-current candidates or the stated-empty form, empty
  string for an absent span per ADR 0025), inventory instructions derived from each collection
  group's description, and a plain-English `buildFillInstructions` naming the positive row, its
  siblings and the excluded rows. `extractInventoryCall` is the roster-plus-usage form of
  `extractInventory`, and the inventory phase (so `scopedInstanceExtractor` and `instanceLadder`)
  now merges a reported `InventoryCall`'s real token usage into the run's totals — a bare-Roster
  callback still reports one call and no tokens (ADR 0051).
- 8606411: Add the versioned schema-plan contract, exact inventory coverage validation and canonical browser-safe plan identity. Move the provenance-aware field inventory into core while retaining the CLI's existing import surface.
- 91b9d05: `scopedInstanceExtractor` takes an opt-in `retryInventory` flag that raises the inventory phase's retries to the fill calls' budget — one malformed or transient roster reply no longer fails the whole case (the per-group anchor's rule, ADR 0052, now available to the preset's own callers). The default stays one-shot: callers that pass nothing keep today's behaviour byte for byte.
- 5302513: `describeExtraction` reports, beside a per-group call shape, the measured conditions that excluded single-shot — the whole schema's nullable-union count over its cap, its serialized size over a supplied byte cap, or forced partitions — each with its measured value and limit where one exists, as `singleShotExclusions`.
- d675ad3: Per-group extraction can anchor a partitioned collection group on an inventory:
  the new opt-in `perGroupPlan`/`perGroupExtractor` option `anchorInventory` (the
  T1 schema-driven `schemaInventory(…).inventory` composes directly) replaces a
  collection group split across same-key pieces with one sub-extractor — one
  inventory call interpreted for that group, then a batched fill over its pieces,
  every element keyed by its roster id — so the pieces can never disagree on rows,
  the failure a trial surfaced as per-group merge parse errors. The anchor's
  inventory attempt is retried under the fill calls' budget, and `schemaInventory`'s
  roster schema no longer rejects a later candidate whose `distinguishedBy` is
  empty. Without the option, behaviour is unchanged except that a legacy merge of
  same-key pieces with different row counts fails with a message naming that cause
  and the option (ADR 0052).
- 85e3505: Rename four public names to read better next to the rest of the API. The packages are 0.x, so this ships as a minor with no deprecation alias.

  - `Recording` is now `AudioCapture` (it pairs with `DocumentCapture`); `recordingSchema` is now `audioCaptureSchema` and `baseRecordingSchema` is now `baseAudioCaptureSchema`. Persisted data is unchanged — the `kind: "audio"` literal and every storage field name stay as they were.
  - `hedged` is now `hedgedTranscriber`, matching `hedgedExtractor`; its option type `HedgedOptions` is now `HedgedTranscriberOptions`.
  - `ChatRequest.response_format` is now `ChatRequest.responseFormat`, matching `maxTokens`. Only the TypeScript member changed: each transport still sends its current wire body, so OpenAI's chat surface keeps the `response_format` wire field.
  - `createSequentialExtractor` and `createConcurrentExtractor` are no longer exported from the barrel. They stay as the internal engines behind `fallbackExtractor` and `raceExtractor` — use those instead.

- 68dc184: A string leaf whose schema declares `format: "date"` compares as a calendar date in eval: ISO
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
- e76e1db: Remove internal names from the public barrel: `abstainedValue`, `addUsage`, `buildFieldPath`, `CapabilityCache` (with the `CapabilityCacheOptions` type), `capturePayloadSchema`, `createCaptureStorageScope`, `createPluginStorage`, `createPluginStorageScope`, `DEFAULT_FAKE_TRANSCRIBER_ENGINE`, `DEFAULT_MIME_TYPE_PREFERENCES`, `fieldDescriptionsMode`, `holdLock` (with the `HeldLock` type), `partitionLabelLine`, `projectFillExample`, `relayItemLock`, `retypeToPatchValue`, `TRANSCRIBER_UNAVAILABLE_REASONS`, and `writableGroupEntry`. None has an importer outside the package; each is either still used internally or kept where it is unused. If you relied on one, open an issue.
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

- 6fb69fe: Add internal nested schema-plan projection and planned-group compilation with single-owner row citations and existing cap packing.
- 13616f9: `stripOptionalNullable` now carries the description of the outermost optional/nullable wrapper that HAS one, at any depth of the chain — previously it read only the outermost wrapper. `z.fromJSONSchema` renders a property that is absent from its parent's `required` list and carries `"nullable": true` plus a `description` as `ZodOptional(ZodNullable(leaf))` with the text on the middle `ZodNullable`, so that description was silently dropped: `walkLeafInventory` reported the leaf as undescribed, and everything built from the walk — the field-guidance block rendered into extraction prompts, and `ribo schema inspect`'s guidance coverage figure — lost the text with it. The outer-described-wins rule is unchanged: when several layers carry a description, the outermost-described wrapper's text still wins. Schemas whose descriptions were already found (the outermost wrapper, or the inner type itself) behave exactly as before.
- a39efc5: `presenceNarrowedExtractor`'s fill phase now honours the same split caps the per-group strategy honours. It previously sent exactly one value-extraction call per group with present leaves, however large the group's narrowed schema — so under a byte-capped route (the Helix vendor cap of 32,768 serialized characters on the real Snugg Pro schema) it could send an over-cap call the per-group path would have partitioned, and the route refused it. The fill now narrows first and then splits each group's narrowed schema through the same `splitExtractionSchema` the per-group plan partitions with: `presenceFillPhase` (and the preset, which forwards it) takes `maxNullableUnionsPerGroup` (same default, `MAX_NULLABLE_UNIONS_PER_CALL`) and `maxSerializedCharsPerGroup` (same pass-through, off when absent). One fill item per piece, so a failed piece nulls only its own leaves under `onItemFailure: "skip"`, and a collection group's pieces zip back by instance index — presence still decides which leaves, never how many instances. Narrowing runs before the split, so a group with few present leaves still costs one call.

  `ribo schema inspect`'s `presenceNarrowedAtMost` moves with the fix: it is now the group count (presence, one call per group always) plus the split's own grouped-piece count under the reported caps — the all-present worst case the agreement test pins, partition included — instead of the old `2 × groupCount`. The JSON contract's shape is unchanged, so `contractVersion` stays at 3.

  The adapter's entry covers its new presence-narrowed cap test against the real schema and vendor cap — no runtime change.

- c8c5461: `ChatCompletion`'s documentation now names the CLI transport's home as `@azx/ribo-cli`'s `cli-chat.ts`; it named a path that no longer exists. No runtime change.
- a258472: **`@huggingface/transformers` 4.2.0 → 4.3.2**, which brings ONNX Runtime 1.31. `q8` and `int8` models
  now load on WASM without overriding `onnxruntime-web`; if you added that override, remove it.

  **Copy the runtime files again when you upgrade.** The `ort-wasm-simd-threaded*` files behind
  `wasmPaths` must come from the same version as the library. The runtime binary is now about 27 MB, up from 24. The default download sizes now include it for Moonshine too, where it was missing. Models already downloaded are still used.

## 0.1.0

### Minor Changes

- 7fba323: First release.
- c6e52d8: Add `scriptedChat(respond, options?)` — a public scripted chat client, the `ChatClient`
  counterpart to `FakeExtractor` and `FakeTranscriber`. It drives the chat-based extractors
  (`singleShotExtractor`, `perGroupExtractor`, the phased strategies) deterministically with no
  model: a fixed reply or a per-call callback, every request recorded on `calls` in order (failed
  and aborted calls included), thrown `ChatError`s passed through unchanged so arbitration and
  retry see what a real transport would throw, an abortable per-call `delay`, and a
  runtime-controllable `capability()` with `setCapability` and `reset()`.

### Patch Changes

- 48c0647: `helixChat`'s `token` option is now optional. A deployed Helix app authenticates to its same-origin
  gateway with the session cookie and has no token, so it no longer has to pass a placeholder and cast
  around the type. When `token` is absent no `authorization` header is sent at all; behaviour with a
  token is unchanged (`Bearer <token>`).

  Also fixes stale API names in `@azx/ribo-core`'s and `@azx/ribo-ui-react`'s README code samples
  (`openOutbox` → `openStorage`; `useOutboxItems`/`useHostOutbox` → `useCaptures` and the
  provider's `storage` instance).
