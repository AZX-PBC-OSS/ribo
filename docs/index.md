---
layout: home

hero:
  name: Ribo
  text: Structured extraction you can check
  tagline: >-
    Turn a PDF, a dictation, or both at once into structured data — every field carrying a quote
    from the source, checked against it, and accepted by a human before it lands. Offline-first,
    and pluggable at every seam.
  actions:
    - theme: brand
      text: Try the CLI
      link: /cli/
    - theme: alt
      text: Get Started
      link: /guide/installation
    - theme: alt
      text: Why Ribo
      link: /guide/motivation
    - theme: alt
      text: Compare
      link: /guide/comparison
    - theme: alt
      text: API Reference
      link: /reference/
---

Two ways in. Try it on your documents first; build it into an app when it proves out.

## Try it on your documents

The CLI (`@azx/ribo-cli`, published as `@azx-pbc/ribo-cli`) is the fast path:

```bash
pnpm add -D @azx-pbc/ribo-cli
```

`ribo schema init` drafts an extraction schema from a few sample documents, from what they
actually say. `ribo corpus propose` drafts the expected answers and `ribo corpus review` walks you
through each one — value, quote, source — before anything is scored. Then `ribo eval` runs your
documents through a model and scores every field and every list row against what you confirmed,
and `ribo compare` lines two runs up.

It runs against any OpenAI-compatible API — including a local endpoint on your own machine, where
no key is needed on loopback (tested against a stub server) — or against the `claude` or `codex`
CLI you already have installed, on your own subscription.

The full walkthrough is in [the CLI docs](/cli/).

> **A note on scopes.** Packages publish under the `@azx-pbc` npm scope; in this repository, the
> package names and import paths still read `@azx/` until the scope rename.

## Build it into an app

Ribo is a browser-side, offline-first library. It takes PDFs, dictation, or several of both at
once, runs them through a model, and returns each field with the quote it came from — checked
against the source. A person reviews the fields. An adapter writes them into your system of
record. Four properties carry it:

- **Schemas bigger than one call.** A real system of record has hundreds of fields, and a
  provenance envelope multiplies them. Ribo partitions the target schema across calls, fills the
  gaps, and reassembles one result — because "pass your JSON schema to the API" stops working long
  before your schema does.
- **Provenance that is checked.** Every field arrives with a source quote, and Ribo checks that
  the quote is actually in the source. A made-up citation is caught, not merely unlikely — no
  confidence score can do that.
- **Human review is a contract.** Review is a stage in the pipeline, not a UI you write
  afterwards. Each leaf carries its own schema, so a review screen renders and validates itself —
  and nothing ships until a person has seen every field.
- **Any source, one pipeline.** A PDF, a report, a dictation — joined into one session and
  extracted once. Capture and transcription know what a microphone is; extraction and everything
  after don't need to.

Start with [Installation](/guide/installation), or see [Why Ribo](/guide/motivation) for the five
problems the library exists to solve.
