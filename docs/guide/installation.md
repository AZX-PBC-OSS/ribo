# Installation

## As a consumer

Packages publish under the `@azx-pbc` npm scope; in this repository, the package names and import
paths still read `@azx/` until the scope rename. They are not on a registry yet — until they are,
install from source (below). The examples on this site import the source package names.

```bash
pnpm add @azx-pbc/ribo-core
```

Add a UI or engine package as your app needs it, for example:

```bash
pnpm add @azx-pbc/ribo-ui-react @azx-pbc/ribo-chat-openai
```

**Peer dependencies.** `@azx/ribo-ui-react` declares `react` and `react-dom` as peers
(`^18.3 || ^19`) — install a matching React yourself. It also declares `@azx/ribo-core` as a peer
rather than a plain dependency, because its provider hands your app's own `Recorder` and `Storage`
instances across the package boundary: your app and `ribo-ui-react` must share one copy of core,
or those objects stop being `instanceof` what the library expects.

## From source

Ribo is a pnpm workspace. It requires **Node >= 24** and **pnpm 10.34.5** (pinned via
`packageManager`; `corepack enable` honors it).

```bash
pnpm install                  # bootstrap the workspace
./check.sh                    # the one "am I done?" signal: typecheck, lint, format, build, test
pnpm --filter playground dev  # dev server on http://localhost:5173
```

The `playground/` app composes every publishable package from TypeScript source, so editing a package's
`src/index.ts` hot-updates the page with no build step — a good way to see how the pieces fit
together before you write against the published packages.

**API pages:** [`Recorder`](/api/recorder) and the engine pages —
[`OnDeviceTranscriber`](/api/ondevice-transcriber), [`ManagedTranscriber`](/api/managed-transcriber),
[`PdfjsTranscriber`](/api/pdfjs-transcriber) and
[`ManagedDocsTranscriber`](/api/managed-docs-transcriber) — the packages this page tells you to
install, one page each.

## Next

**[Quick Start](/guide/quick-start)** — extract and check your first field, with no credentials
and no model.
