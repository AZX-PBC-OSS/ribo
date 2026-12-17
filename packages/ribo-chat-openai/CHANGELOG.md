# @azx/ribo-chat-openai

## 0.2.0

### Minor Changes

- 7e5e180: `openAiChat`'s `apiKey` is now optional: when it is absent (or empty) the transport sends no
  `Authorization` header at all — for a keyless endpoint such as a local loopback model server —
  while a configured key keeps the bearer header exactly as before.
- 85e3505: Follow @azx/ribo-core's rename of `ChatRequest.response_format` to `ChatRequest.responseFormat`. The outgoing request body is unchanged — it still sends `response_format` on the wire, now pinned by a new wire-drift test.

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

- Updated dependencies [7fba323]
- Updated dependencies [48c0647]
- Updated dependencies [c6e52d8]
  - @azx/ribo-core@0.1.0
