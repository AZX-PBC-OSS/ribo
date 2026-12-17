# @azx/ribo-chat-helix

## 0.2.0

### Minor Changes

- 85e3505: Follow @azx/ribo-core's rename of `ChatRequest.response_format` to `ChatRequest.responseFormat`. The flattened Helix wire body is unchanged and a new wire-drift test pins it, asserting the body carries no `response_format` key.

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
- 48c0647: `helixChat`'s `token` option is now optional. A deployed Helix app authenticates to its same-origin
  gateway with the session cookie and has no token, so it no longer has to pass a placeholder and cast
  around the type. When `token` is absent no `authorization` header is sent at all; behaviour with a
  token is unchanged (`Bearer <token>`).

  Also fixes stale API names in `@azx/ribo-core`'s and `@azx/ribo-ui-react`'s README code samples
  (`openOutbox` → `openStorage`; `useOutboxItems`/`useHostOutbox` → `useCaptures` and the
  provider's `storage` instance).

### Patch Changes

- Updated dependencies [7fba323]
- Updated dependencies [48c0647]
- Updated dependencies [c6e52d8]
  - @azx/ribo-core@0.1.0
