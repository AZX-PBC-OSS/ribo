# @azx/ribo-transcriber-ondevice

## 0.2.0

### Minor Changes

- 85e3505: Follow @azx/ribo-core's renames: `Recording` is now `AudioCapture` and `hedged` is now `hedgedTranscriber`. Persisted data is unchanged.
- a258472: **`@huggingface/transformers` 4.2.0 → 4.3.2**, which brings ONNX Runtime 1.31. `q8` and `int8` models
  now load on WASM without overriding `onnxruntime-web`; if you added that override, remove it.

  **Copy the runtime files again when you upgrade.** The `ort-wasm-simd-threaded*` files behind
  `wasmPaths` must come from the same version as the library. The runtime binary is now about 27 MB, up from 24. The default download sizes now include it for Moonshine too, where it was missing. Models already downloaded are still used.

- e76e1db: Trim both entry points to their real public surface.

  The root barrel drops `ONDEVICE_WHISPER_ENGINE` (the deprecated, superseded engine constant), the engine-id helpers `ONDEVICE_ENGINE_PREFIX`, `ondeviceEngineId`, `shortModelName` and the `EngineIdentity` type, the download byte table `MODEL_DOWNLOAD_BYTES`, `VAD_MODEL_ID`, `VAD_DOWNLOAD_BYTES`, `STREAMING_VAD_MODEL_ID` and `STREAMING_VAD_DOWNLOAD_BYTES`, the hint prompt builder `buildHintPrompt`, and the RTF verdict cache plumbing `RTF_VERDICT_CACHE_NAME`, `readRtfVerdict` and `writeRtfVerdict`. `isModelCached`, `estimateDownloadBytes`, `DEFAULT_RTF_THRESHOLD`, every transcriber class, and the options and result types their signatures name stay public.

  The `./worker` subpath now exports only `handleMessage` and the `TranscribeWorkerRequest` type; the segmentation, progress-normalising and session-bookkeeping helpers (`WORKER_ENTRY_NAME`, `normalizeProgress`, `planChunks`, `serialize`, `clearCancelledTranscribes`, `clearLiveSessions`, `injectLiveSession`, `processPendingClose`) moved to an internal module that is not published.

### Patch Changes

- 253f386: On-device transcription works after a page reload again. A model that was already downloaded failed to
  load in a fresh worker with "both local and remote models are disabled", even though `capability()`
  reported `ready`; it only worked after another `prime()`. Cached models now load without one, and
  transcribing still never downloads: a file missing from the cache fails with a message that says to
  call `prime()`.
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
