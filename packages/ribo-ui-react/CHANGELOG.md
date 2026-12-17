# @azx/ribo-ui-react

## 0.2.0

### Minor Changes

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

- 48c0647: `helixChat`'s `token` option is now optional. A deployed Helix app authenticates to its same-origin
  gateway with the session cookie and has no token, so it no longer has to pass a placeholder and cast
  around the type. When `token` is absent no `authorization` header is sent at all; behaviour with a
  token is unchanged (`Bearer <token>`).

  Also fixes stale API names in `@azx/ribo-core`'s and `@azx/ribo-ui-react`'s README code samples
  (`openOutbox` → `openStorage`; `useOutboxItems`/`useHostOutbox` → `useCaptures` and the
  provider's `storage` instance).

- Updated dependencies [7fba323]
- Updated dependencies [48c0647]
- Updated dependencies [c6e52d8]
  - @azx/ribo-core@0.1.0
