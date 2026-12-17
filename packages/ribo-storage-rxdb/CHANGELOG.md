# @azx/ribo-storage-rxdb

## 0.2.0

### Minor Changes

- e76e1db: Remove the outbox-era database helpers from the public barrel: `openOutboxDatabase`, `removeOutboxDatabase` and the `OutboxDatabase` type. The package still uses them internally under their storage-era names — `openStorageDatabase`, `removeStorageDatabase` and `StorageDatabase` — and the barrel now re-exports `StorageDatabase` so `createRxdbBackend`'s signature stays reachable.

  **If you are migrating from the old vendored `@azx/ribo-core`, whose `OutboxDatabase` helper opened this package's database directly: do not reach for these names. Use `openStorage` with `openRxdbBackend()` instead — it opens the same database, runs the same migrations, and returns the storage port the engine speaks.**

### Patch Changes

- 85e3505: Test-only: the durability tests pick up @azx/ribo-core's rename of `Recording` to `AudioCapture`. No public surface changed.
- 694ec54: **rxdb 17.6.0 → 17.7.2.** Ribo's persisted schemas and their versions are unchanged. Two fixes matter
  here: change events are no longer kept in memory for the life of the page, and a schema migration
  that was interrupted no longer loses the documents it had already handled when the collection is next
  opened at a newer version.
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
