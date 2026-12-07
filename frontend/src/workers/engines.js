// Tells the core where its WebAssembly decoders are in the bundled app. They are
// loaded only when a file actually needs them.
import charlsWasm from '@cornerstonejs/codec-charls/decodewasm?url';
import openJpegWasm from '@cornerstonejs/codec-openjpeg/decodewasm?url';
import unrarWasm from 'node-unrar-js/esm/js/unrar.wasm?url';
import { setCodecLoaders } from '../core/dicom/codecs';
import { setRarLoader } from '../core/archive';

let installed = false;

export function installEngines() {
  if (installed) return;
  installed = true;
  setCodecLoaders({
    charls: async () => {
      const factory = (await import('@cornerstonejs/codec-charls/decodewasmjs')).default;
      return factory({ locateFile: () => charlsWasm });
    },
    openJpeg: async () => {
      const factory = (await import('@cornerstonejs/codec-openjpeg/decodewasmjs')).default;
      return factory({ locateFile: () => openJpegWasm });
    },
  });
  setRarLoader(async () => {
    const { createExtractorFromData } = await import('node-unrar-js');
    const res = await fetch(unrarWasm);
    return { createExtractorFromData, wasmBinary: await res.arrayBuffer() };
  });
}
