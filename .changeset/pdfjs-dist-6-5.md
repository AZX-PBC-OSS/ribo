---
"@azx/ribo-transcriber-pdfjs": patch
"@azx/ribo-cli": patch
---

**pdfjs-dist 6.4.299 → 6.5.438.** If you pass `workerSrc`, the worker must come from the same
pdfjs-dist version as the library, so re-copy `pdf.worker.min.mjs` from 6.5.438 when you upgrade.
