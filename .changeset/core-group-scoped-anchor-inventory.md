---
"@azx/ribo-core": minor
---

The per-group anchor's inventory provider is group-scoped: the `anchorInventory.inventory` callback now receives the anchored group's key, and `schemaInventory` takes a `groups` option that narrows the roster to named collection groups (one-group narrowings get a per-group wire name, `…-<group>-inventory`), so each anchored group's inventory call lists only its own collection's rows. `perGroupPlan`'s plan reports its anchored groups, and a new `perGroupCallCount(plan)` owns the call arithmetic — one per piece plus one inventory call per anchored partitioned collection group.
