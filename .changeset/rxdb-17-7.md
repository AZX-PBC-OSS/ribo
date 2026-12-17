---
"@azx/ribo-storage-rxdb": patch
---

**rxdb 17.6.0 → 17.7.2.** Ribo's persisted schemas and their versions are unchanged. Two fixes matter
here: change events are no longer kept in memory for the life of the page, and a schema migration
that was interrupted no longer loses the documents it had already handled when the collection is next
opened at a newer version.
