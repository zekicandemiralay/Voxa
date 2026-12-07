// The JPEG-LS and JPEG 2000 decoders are WebAssembly. How their .wasm file is
// found differs between the app (a bundled asset URL) and the tests (a file on
// disk), so the loaders are set from outside with setCodecLoaders().
let charlsLoader = null;
let openJpegLoader = null;
let charls = null;
let openJpeg = null;

export function setCodecLoaders(loaders) {
  charlsLoader = loaders.charls;
  openJpegLoader = loaders.openJpeg;
  charls = null;
  openJpeg = null;
}

export function loadCharls() {
  if (!charlsLoader) throw new Error('JPEG-LS decoder not configured');
  if (!charls) charls = charlsLoader();
  return charls;
}

export function loadOpenJpeg() {
  if (!openJpegLoader) throw new Error('JPEG 2000 decoder not configured');
  if (!openJpeg) openJpeg = openJpegLoader();
  return openJpeg;
}
