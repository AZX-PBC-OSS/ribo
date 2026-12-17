# @azx/ribo-transcriber-pdfjs

## 0.2.0

### Minor Changes

- e76e1db: Remove the pdf.js plumbing from the public barrel: the text-reading helpers `openDocument`, `readDocumentText` and `resetPdfjsCache`, the item predicate `isPdfTextItem`, the layout tuning constants `COLUMN_SEPARATOR`, `DEFAULT_COLUMN_GAP_PT`, `DEFAULT_ROW_TOLERANCE_PT` and `DEFAULT_WORD_GAP_PT`, and the `OpenDocumentHandle`, `OpenDocumentOptions` and `ReadDocumentTextOptions` types that only parameterise them. `PdfjsTranscriber`, `PAGE_MARKER`, `layoutPageText` and the options and event types their signatures name stay public.

### Patch Changes

- 694ec54: **pdfjs-dist 6.4.299 → 6.5.438.** If you pass `workerSrc`, the worker must come from the same
  pdfjs-dist version as the library, so re-copy `pdf.worker.min.mjs` from 6.5.438 when you upgrade.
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
