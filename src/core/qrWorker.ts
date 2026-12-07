import jsQR from "jsqr";

interface DecodeRequest {
  id: number;
  data: Uint8ClampedArray;
  width: number;
  height: number;
  allowRgb: boolean;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<DecodeRequest>) => void) | null;
  postMessage: (message: unknown) => void;
};

let monoScratch: Uint8ClampedArray | null = null;

function getMonoScratch(byteLength: number): Uint8ClampedArray {
  if (!monoScratch || monoScratch.length < byteLength) {
    monoScratch = new Uint8ClampedArray(byteLength);
  }
  return monoScratch.subarray(0, byteLength);
}

function hasStrongChroma(data: Uint8ClampedArray): boolean {
  const pixelCount = data.length >>> 2;
  const step = Math.max(1, Math.floor(pixelCount / 256));
  let colored = 0;
  for (let p = 0; p < pixelCount; p += step) {
    const i = p << 2;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (max - min > 45) {
      colored += 1;
      if (colored >= 8) return true;
    }
  }
  return false;
}

function decodeChannel(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  chOffset: number
): string | null {
  const len = data.length;
  const mono = getMonoScratch(len);
  let minV = 255;
  let maxV = 0;

  for (let i = 0; i < len; i += 4) {
    const v = data[i + chOffset];
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    mono[i] = v;
    mono[i + 1] = v;
    mono[i + 2] = v;
    mono[i + 3] = 255;
  }

  // Pass 1: native adaptive jsQR on isolated channel
  const direct = jsQR(mono, width, height, { inversionAttempts: "dontInvert" });
  if (direct) return direct.data;

  // Pass 2: hard contrast-stretch recovery if H.264 chroma ringing softened edges
  if (maxV - minV > 40) {
    const thresh = Math.round(minV + (maxV - minV) * 0.52);
    for (let i = 0; i < len; i += 4) {
      const b = mono[i] < thresh ? 0 : 255;
      mono[i] = b;
      mono[i + 1] = b;
      mono[i + 2] = b;
    }
    const boosted = jsQR(mono, width, height, { inversionAttempts: "dontInvert" });
    if (boosted) return boosted.data;
  }

  return null;
}

workerScope.onmessage = (e: MessageEvent<DecodeRequest>) => {
  const { id, data, width, height, allowRgb } = e.data;
  const found = new Set<string>();

  if (allowRgb && hasStrongChroma(data)) {
    for (let ch = 0; ch < 3; ch++) {
      const val = decodeChannel(data, width, height, ch);
      if (val) found.add(val);
    }
    if (found.size > 0) {
      workerScope.postMessage({ id, values: Array.from(found) });
      return;
    }
  }

  const code = jsQR(data, width, height, { inversionAttempts: "dontInvert" });
  if (code) found.add(code.data);
  workerScope.postMessage({ id, values: Array.from(found) });
};