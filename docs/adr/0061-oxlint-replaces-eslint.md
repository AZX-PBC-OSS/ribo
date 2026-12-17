# 0061. oxlint replaces ESLint

Status: Accepted
Date: 2026-12-17

## Context

`typescript-eslint` supports TypeScript below 6.1, so ESLint was one of the things holding this repo
on TypeScript 6. It was also slow: 22–26 seconds for the repo.

oxlint's type-aware rules run on TypeScript 7, through `oxlint-tsgolint`. We compared the two on the
same tree, with planted violations and our existing suppressions removed. ESLint reported 43
problems. oxlint reported 36 of those and nothing else.

- Six of the seven it missed are `no-unnecessary-type-assertion`: redundant casts, not bugs.
- The seventh is `no-useless-assignment`, which oxlint ships as experimental and the migration tool
  leaves off.

## Decision

Lint runs on oxlint, configured in `.oxlintrc.json`. The rule set is the one ESLint ran, including
the headless boundary and property-style method signatures. `no-useless-assignment` is turned on
despite its experimental status, and `no-undef` runs on plain JavaScript files.

The React hooks rules are on for `@azx/ribo-ui-react` and the playground. A comment in the source
said they already were, but the ESLint config never loaded them.

## Consequences

- `pnpm lint` takes about 3 seconds.
- Some redundant casts that ESLint would have flagged now pass.
- Suppressions are written `oxlint-disable-next-line typescript/<rule>`.
- Editors need the oxc extension in place of the ESLint one.
- `oxlint` and `oxlint-tsgolint` are pinned exactly, like the rest of the toolchain.
