import { expect, test } from "vitest";

import wavUrl from "../testdata/energy-audit-48k-mono.wav?url";
import { OnDeviceTranscriber } from "./index.js";

/**
 * OPT-IN, NOT GATED. Runs only under `vitest.manual.config.ts`.
 *
 * What a page reload does: the model is already in `transformers-cache`, and a NEW worker has to
 * load it without anyone calling `prime()` again.
 *
 *   pnpm exec vitest run --config packages/ribo-transcriber-ondevice/vitest.manual.config.ts \
 *     packages/ribo-transcriber-ondevice/src/cold-worker.manual.ts
 */
declare const __ORT_WASM_BASE__: string;

const make = (modelId: string): OnDeviceTranscriber =>
  new OnDeviceTranscriber({
    modelId,
    device: "wasm",
    dtype: "q8",
    wasmPaths: __ORT_WASM_BASE__,
    createWorker: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
  });

const recording = {
  id: "cold-worker",
  capturedAt: "2026-12-17T10:00:00.000Z",
  kind: "audio" as const,
  durationMs: 11_000,
  mimeType: "audio/wav",
  ctx: {},
};

const clip = async (): Promise<Blob> => (await fetch(wavUrl)).blob();

test.each(["onnx-community/moonshine-tiny-ONNX", "onnx-community/whisper-tiny.en"])(
  "a primed %s transcribes in a fresh worker that never primed",
  async (modelId) => {
    const first = make(modelId);
    await first.prime();
    first.dispose();

    const second = make(modelId);
    expect((await second.capability()).status).toBe("ready");
    const transcript = await second.transcribe(recording, await clip());
    second.dispose();
    expect(transcript.text).toMatch(/blower door/i);
  },
);

test("with nothing cached it fails without downloading, and prime() then recovers", async () => {
  await caches.delete("transformers-cache");
  const transcriber = make("onnx-community/moonshine-tiny-ONNX");

  await expect(transcriber.transcribe(recording, await clip())).rejects.toThrow(
    /not in the model cache/,
  );
  expect(
    await caches
      .has("transformers-cache")
      .then(async (has) =>
        has ? (await (await caches.open("transformers-cache")).keys()).length : 0,
      ),
  ).toBe(0);

  await transcriber.prime();
  const transcript = await transcriber.transcribe(recording, await clip());
  transcriber.dispose();
  expect(transcript.text).toMatch(/blower door/i);
});
