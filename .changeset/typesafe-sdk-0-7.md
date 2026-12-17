---
"@azx/ribo-systemone-managed": patch
---

**@typesafe-ai/sdk 0.6.0 → 0.7.0.** The new SDK compresses larger request bodies with zstd by default.
Ribo turns that off, so requests stay plain JSON and proxies and self-hosted endpoints keep working.
