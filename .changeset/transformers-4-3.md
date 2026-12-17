---
"@azx/ribo-transcriber-ondevice": minor
"@azx/ribo-core": patch
---

**`@huggingface/transformers` 4.2.0 → 4.3.2**, which brings ONNX Runtime 1.31. `q8` and `int8` models
now load on WASM without overriding `onnxruntime-web`; if you added that override, remove it.

**Copy the runtime files again when you upgrade.** The `ort-wasm-simd-threaded*` files behind
`wasmPaths` must come from the same version as the library. The runtime binary is now about 27 MB, up from 24. The default download sizes now include it for Moonshine too, where it was missing. Models already downloaded are still used.
