# Ribo

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D24-brightgreen.svg)](.nvmrc)
[![pnpm](https://img.shields.io/badge/pnpm-10.34.5-f69220.svg)](package.json)

**Structured extraction you can check.**

There are two ways in. Try it on your documents first; build it into an app when it proves out.

## Try it on your documents

The CLI (`@azx/ribo-cli`, published as `@azx-pbc/ribo-cli`) is the fast path. Give it a few sample
documents and `ribo schema init` drafts an extraction schema from what they actually say.
`ribo corpus propose` drafts the expected answers and you review each one — value, quote, source —
with `ribo corpus review`. Then `ribo eval` runs a corpus of documents through a model and scores
every field and every list row against what you confirmed, and `ribo compare` lines two runs up so
a change shows up as numbers.

```bash
pnpm add -D @azx-pbc/ribo-cli
```

It runs against any OpenAI-compatible API — including a local endpoint on your own machine, where
no key is needed on loopback (tested against a stub server) — or against the `claude` or `codex`
CLI you already have installed, on your own subscription.

The full walkthrough is in [the CLI docs](docs/cli/index.md).

> **A note on scopes.** Packages publish under the `@azx-pbc` npm scope (for example
> `@azx-pbc/ribo-cli`); in this repository, the package names and import paths still read `@azx/`
> until the scope rename.

## Build it into an app

Ribo fills a schema from documents and speech, in a browser, with a person checking the result.

You give it a zod schema of the fields you need. It takes PDFs, dictation, or several of both at
once, runs them through a model, and returns each field with the quote it came from. It checks that
the quote is actually in the source. A person reviews the fields. An adapter writes them into your
system of record.

It runs client-side and keeps working without a network.

## Why a library

Five things make this a library instead of a script:

1. Real schemas are too large for one model call. Ribo splits the schema, runs the calls, and
   reassembles one result.
2. Models cite text that isn't there. Ribo checks every quote against the source and flags the ones
   that fail.
3. Someone has to approve the output. Review is an API that addresses individual fields, not a
   screen you write later.
4. Field work happens without signal. Captures and jobs persist locally and resume.
5. The output has to reach the right record in a real system, which is a separate problem from
   extracting it.

Ribo does not parse documents. It calls something else for that, and you choose what.

## What works today

The pipeline runs as two persisted state machines, split where the code splits: capture and
transcription belong to a **recording**; extraction, review and write-back belong to a **session**.
The recording half knows what a microphone is; the session half does not.

- **Recording:** `recording → queued → transcribing → transcribed`, with a resting `failed` the
  relay retries after backoff and a terminal `dead`. A recording is finished, from the relay's
  perspective, once it is text.
- **Session:** `open → extracting → awaiting-review → writing → done`, the same `failed`/`dead`
  split. One or more recordings join into a session, and extraction, review and write-back all
  happen there — never on the recording.

Stage by stage:

- **Capture** — `Recorder` negotiates a container and records from the microphone. `CapturePayload` is
  a union of `AudioCapture` and `DocumentCapture`, so a PDF enqueues through the same path as a
  dictation.
- **Transcribe** — four engines implement `Transcriber`: on-device speech (`@azx/ribo-transcriber-ondevice`,
  Moonshine by default), managed speech (`@azx/ribo-transcriber-managed`), pdf.js against a PDF's
  existing text layer (`@azx/ribo-transcriber-pdfjs`), and a hosted document-understanding API
  (`@azx/ribo-transcriber-managed-docs`). `firstCapable`, `fallbackTranscriber` and `hedgedTranscriber` compose
  them. On clean, authored text-to-speech audio, the on-device path's previous default
  (`whisper-base.en`) ran at ~6× real time with 8.0% WER — a floor, not a field forecast. Word-error
  rate against real field speech is not yet measured for either model
  ([the numbers](docs/implementation/14-transcription-measurement.md)).
- **Extract** — a session's joined transcript becomes structured fields through an `Extractor`:
  `@azx/ribo-core` ships the managed default (`singleShotExtractor`) plus a per-group
  strategy (`perGroupExtractor`) that partitions a schema too big for one call across concurrent
  calls — driven through a chat transport from `@azx/ribo-chat-openai` (OpenAI-compatible) or
  `@azx/ribo-chat-helix` (the Helix platform's own route); `@azx/ribo-extractor-ondevice` runs the
  same contract against an on-device chat model in
  three phases. Every field arrives in a provenance envelope (`{ value, confidence, sourceSpan }`),
  and `isSpanGrounded` checks the span against the source text. Extraction quality has no current
  measured figure: the annotated corpus that produced earlier numbers is written in a field
  vocabulary the adapter no longer uses, so the acceptance gate refuses to emit a score instead of a
  meaningless one.
- **Review** — `buildReviewRequest` / `resolveReview` turn a session's extraction into a flat list of
  per-leaf review items, each carrying its own schema; a session parks at `awaiting-review` and only
  an explicit `storage.sessions.submitReview` moves it forward.
- **Write-back** — the `ToolAdapter` contract and `snuggProAdapter` exist, and the platform side is
  confirmed: the Helix egress layer signs each Snugg Pro request server-side and injects its stored
  credential, verified against staging on 2026-09-21 (see
  [Helix platform asks](docs/implementation/13-helix-platform-asks.md)). On the adapter side,
  `createSnuggProAdapter({ fetchImpl })` turns one group's reviewed patch into one vendor request and
  resolves with the write receipt a retry reuses — the credential itself lives in the transport the
  host supplies, never in the package.

Work never depends on a live network: a recording enters a durable RxDB **storage** at capture and a
foreground relay drives each state machine forward when connectivity allows. The app shell and any
on-device model weights are cached so a returning user boots and records fully offline. **iOS
on-device transcription is out of scope** for now (the managed STT path covers it).

## Quick start

Requires **Node >= 24** and **pnpm 10.34.5** (pinned via `packageManager`; `corepack enable` honors
it).

```bash
pnpm install                  # bootstrap the workspace
./check.sh                    # the one "am I done?" signal: typecheck, lint, format, build, test
pnpm --filter playground dev  # dev server on http://localhost:5173
```

> **Versioned, not on npm.** Releases are cut as git tags and GitHub releases (see
> [Releasing](CONTRIBUTING.md#releasing)); there is no registry yet. Every example in this repo
> imports the real package names (`@azx/ribo-core` and friends) the way a real consumer would; until
> a registry exists, consume packages from workspace source the way `playground/` does.

The `playground/` app composes all packages from TypeScript source, so editing a package's
`src/index.ts` hot-updates the page with no build step.

## Architecture at a glance

The publishable packages. Dependencies point **inward, toward `ribo-core`**; every transcriber,
extractor and adapter package depends on it and never on each other, so adding a second host tool is
a new adapter package and nothing else.

| Package                              | What it is                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@azx/ribo-cli`                      | The command line: drafts a schema from sample documents, proposes and reviews expected answers, scores a corpus against any OpenAI-compatible endpoint (including a local one), `claude` or `codex`, and compares runs — see [the CLI docs](docs/cli/index.md).                 |
| `@azx/ribo-core`                     | The headless engine: capture, the recording and session state machines (durable storage + relay), transcription and extraction contracts + selection, connectivity, the review contract, work-safety. No React, no DOM rendering.                                               |
| `@azx/ribo-ui-react`                 | Headless React hook layer over the engine — `RiboProvider` plus recorder, review, storage, connectivity and work-safety hooks. No components beyond `RiboProvider`, no markup.                                                                                                  |
| `@azx/ribo-storage-rxdb`             | The RxDB implementation of core's storage port — the durable substrate under capture, session and key-value stores. Core owns the contracts and the domain logic; this owns everything RxDB-shaped, including the schema versions.                                              |
| `@azx/ribo-transcriber-ondevice`     | On-device speech transcription implementing `Transcriber` (Moonshine by default, Whisper models still selectable), running inference in a Web Worker. Separate package because `@huggingface/transformers` pulls heavy native deps no non-transcribing consumer should inherit. |
| `@azx/ribo-transcriber-managed`      | Managed speech transcription (Azure AI Speech Fast Transcription) proxied through the host's transport. It never holds a credential — it takes an endpoint and an injected `fetch`.                                                                                             |
| `@azx/ribo-transcriber-pdfjs`        | PDF transcription via pdf.js: extracts a PDF's existing text layer, and refuses a document with no text layer — it cannot OCR.                                                                                                                                                  |
| `@azx/ribo-transcriber-managed-docs` | A hosted document-understanding API behind the host's transport, for scans and layouts pdf.js can't read. Composes with `ribo-transcriber-pdfjs` through `fallbackTranscriber`.                                                                                                 |
| `@azx/ribo-chat-openai`              | The OpenAI-compatible chat transport (`openAiChat`) over `@azx/ribo-core`'s `ChatClient` seam — POSTs to `${baseUrl}/chat/completions` with an injected key and `fetch`.                                                                                                        |
| `@azx/ribo-chat-helix`               | The Helix platform's provider-neutral LLM route transport (`helixChat`) over the same seam — a `CapableChatClient` whose capability tracks a live connectivity model.                                                                                                           |
| `@azx/ribo-extractor-ondevice`       | An on-device extractor over Chrome's built-in language model, running presence, span and classify as three phases against the same `Extractor` contract.                                                                                                                        |
| `@azx/ribo-extractor-systemone`      | System One-backed extraction strategies (`corroborateExtractor` and friends). System One answers typed questions with calibrated probabilities but cannot fill a schema, so these sit in front of or behind an extractor rather than replacing one.                             |
| `@azx/ribo-systemone-managed`        | The System One API client (hosted Jev, a self-hosted `kev`, or a fine-tune), classifying its errors as terminal or transient for an arbitration ladder.                                                                                                                         |
| `@azx/ribo-adapter-snuggpro`         | The **reference adapter and worked example**: Snugg Pro's field schema, the extractor instructions/examples, the deterministic normalization pass, and the write-back contract — the only tool-specific surface in the workspace.                                               |

(`@azx/build-config` and `@azx/tsconfig` are private workspace plumbing — shared build and tsconfig
setup, not part of the pipeline, never published.)

The extension points are **`Transcriber`** (how a capture becomes text), **`Extractor`** (how text
becomes fields), **`ToolAdapter`** (where tool-specific knowledge and write-back live), and the
storage's injectable **`RxStorage`** (where the durable queue persists — `AGENTS.md` §5.5). The
consuming field app lives in a **separate repo**; `playground/` is this repo's stand-in for a
consumer.

## Documentation

- **Docs site** — the CLI walkthrough, the narrative guide, the comparison against
  Docling/Mistral/direct structured outputs, offline-first, deep dives, and a generated API
  reference. Run it locally with
  `pnpm docs:dev`, or build the static site with `pnpm docs:build` (`pnpm docs:api` regenerates the
  API reference from each package's public barrel). Hosted on Helix at
  `https://ribo-docs.azx.helix.azxlabs.io`; every push to `main` uploads a preview, and a preview
  goes live when someone promotes it (CONTRIBUTING.md, "Docs").
- **[AGENTS.md](AGENTS.md)** — commands, the architecture map, and the non-obvious mechanisms that must
  not be "simplified". Read it before changing code.
- **[CONTRIBUTING.md](CONTRIBUTING.md)** — setup, the "am I done?" signal, and the conventions that bite.

## License

[MIT](LICENSE) © 2026 AZX-PBC.
