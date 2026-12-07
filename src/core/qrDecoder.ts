import jsQR from "jsqr";

interface DetectedBarcode {
  rawValue: string;
  boundingBox?: DOMRectReadOnly;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats: string[] }) => {
      detect: (source: ImageBitmapSource) => Promise<DetectedBarcode[]>;
    };
  }
}

let nativeDetector: InstanceType<NonNullable<Window["BarcodeDetector"]>> | null = null;

if (typeof window !== "undefined" && window.BarcodeDetector) {
  try {
    nativeDetector = new window.BarcodeDetector({ formats: ["qr_code"] });
  } catch {
    nativeDetector = null;
  }
}

interface PendingJob {
  resolve: (values: string[]) => void;
}

function decodeSyncFallback(imageData: ImageData, allowRgb: boolean): string[] {
  const { data, width, height } = imageData;
  const found = new Set<string>();

  if (allowRgb) {
    const mono = new Uint8ClampedArray(data.length);
    for (let ch = 0; ch < 3; ch++) {
      for (let i = 0; i < data.length; i += 4) {
        const v = data[i + ch];
        mono[i] = v;
        mono[i + 1] = v;
        mono[i + 2] = v;
        mono[i + 3] = 255;
      }
      const res = jsQR(mono, width, height, { inversionAttempts: "dontInvert" });
      if (res) found.add(res.data);
    }
    if (found.size > 0) return Array.from(found);
  }

  const code = jsQR(data, width, height, { inversionAttempts: "dontInvert" });
  if (code) found.add(code.data);
  return Array.from(found);
}

class QrWorkerPool {
  private workers: Worker[] = [];
  private pending = new Map<number, PendingJob>();
  private nextId = 1;
  private rrIndex = 0;
  private initialized = false;
  private available = false;

  private init(): void {
    if (this.initialized) return;
    this.initialized = true;
    if (typeof Worker === "undefined") return;

    try {
      for (let i = 0; i < 4; i++) {
        const w = new Worker(new URL("./qrWorker.ts", import.meta.url), {
          type: "module",
        });
        w.onmessage = (e: MessageEvent<{ id: number; values: string[] }>) => {
          const job = this.pending.get(e.data.id);
          if (job) {
            this.pending.delete(e.data.id);
            job.resolve(e.data.values ?? []);
          }
        };
        w.onerror = () => {
          this.available = false;
        };
        this.workers.push(w);
      }
      this.available = this.workers.length > 0;
    } catch {
      this.available = false;
    }
  }

  public decode(imageData: ImageData, allowRgb = true): Promise<string[]> {
    this.init();
    if (!this.available || this.workers.length === 0) {
      return Promise.resolve(decodeSyncFallback(imageData, allowRgb));
    }

    const id = this.nextId++;
    const worker = this.workers[this.rrIndex++ % this.workers.length];
    return new Promise((resolve) => {
      this.pending.set(id, { resolve });
      const copy = new Uint8ClampedArray(imageData.data);
      worker.postMessage(
        {
          id,
          data: copy,
          width: imageData.width,
          height: imageData.height,
          allowRgb,
        },
        [copy.buffer]
      );
    });
  }
}

const workerPool = new QrWorkerPool();
const quadCanvases: HTMLCanvasElement[] = [];

function getQuadCanvas(index: number, w: number, h: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  let c = quadCanvases[index];
  if (!c) {
    c = document.createElement("canvas");
    quadCanvases[index] = c;
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Could not create quadrant context.");
  return { canvas: c, ctx };
}

function getQuadrantRects(width: number, height: number): Array<[number, number, number, number]> {
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);
  const padX = Math.floor(width * 0.02);
  const padY = Math.floor(height * 0.02);

  return [
    [0, 0, Math.min(width, halfW + padX), Math.min(height, halfH + padY)],
    [
      Math.max(0, halfW - padX),
      0,
      Math.min(width, width - Math.max(0, halfW - padX)),
      Math.min(height, halfH + padY),
    ],
    [
      0,
      Math.max(0, halfH - padY),
      Math.min(width, halfW + padX),
      Math.min(height, height - Math.max(0, halfH - padY)),
    ],
    [
      Math.max(0, halfW - padX),
      Math.max(0, halfH - padY),
      Math.min(width, width - Math.max(0, halfW - padX)),
      Math.min(height, height - Math.max(0, halfH - padY)),
    ],
  ];
}

function probeFrameTraits(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): { isColorful: boolean; isLikely2x2: boolean } {
  let coloredCount = 0;
  const probeYs = [Math.floor(h * 0.25), Math.floor(h * 0.5), Math.floor(h * 0.75)];

  for (const py of probeYs) {
    const row = ctx.getImageData(0, py, w, 1).data;
    const step = Math.max(1, Math.floor(w / 96));
    for (let x = 0; x < w; x += step) {
      const i = x << 2;
      const r = row[i];
      const g = row[i + 1];
      const b = row[i + 2];
      const max = r > g ? (r > b ? r : b) : g > b ? g : b;
      const min = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (max - min > 45) coloredCount += 1;
    }
  }

  // A 2x2 QR grid has a continuous white center gutter down x = w/2
  const sampleH = Math.min(h, w);
  const col = ctx.getImageData(w >> 1, 0, 1, sampleH).data;
  const colStep = Math.max(1, Math.floor(sampleH / 64));
  let totalChecked = 0;
  let brightCount = 0;
  for (let y = 0; y < sampleH; y += colStep) {
    const i = y << 2;
    totalChecked += 1;
    if (col[i] > 210 && col[i + 1] > 210 && col[i + 2] > 210) {
      brightCount += 1;
    }
  }

  return {
    isColorful: coloredCount >= 10,
    isLikely2x2: totalChecked > 0 && brightCount / totalChecked > 0.92,
  };
}

async function scanQuadrantsInParallel(
  canvas: HTMLCanvasElement,
  allowRgb: boolean,
  useNativeDetector: boolean
): Promise<string[]> {
  const rects = getQuadrantRects(canvas.width, canvas.height);
  const jobs = rects.map(async ([sx, sy, sw, sh], idx) => {
    const { canvas: qc, ctx: qctx } = getQuadCanvas(idx, sw, sh);
    qctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

    if (useNativeDetector && nativeDetector) {
      try {
        const qCodes = await nativeDetector.detect(qc);
        if (qCodes.length > 0) {
          return qCodes.map((c) => c.rawValue).filter(Boolean);
        }
      } catch {
        // Fall through to worker decoding
      }
    }

    const imgData = qctx.getImageData(0, 0, sw, sh);
    return workerPool.decode(imgData, allowRgb);
  });

  const batches = await Promise.all(jobs);
  const found = new Set<string>();
  for (const list of batches) {
    for (const val of list) found.add(val);
  }
  return Array.from(found);
}

export async function decodeAllQrsFromCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  tryQuadrants = true
): Promise<string[]> {
  const found = new Set<string>();
  const { isColorful, isLikely2x2 } = probeFrameTraits(ctx, canvas.width, canvas.height);

  // RGB Multiplexed Fast Path (4 parallel workers decode R, G, and B channels = up to 12 QRs/frame)
  if (isColorful) {
    if (tryQuadrants && isLikely2x2 && canvas.width >= 320 && canvas.height >= 320) {
      const quadHits = await scanQuadrantsInParallel(canvas, true, false);
      for (const v of quadHits) found.add(v);
      if (found.size > 0) return Array.from(found);
    }

    const fullData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const fullHits = await workerPool.decode(fullData, true);
    for (const v of fullHits) found.add(v);
    if (found.size > 0) return Array.from(found);

    if (tryQuadrants && !isLikely2x2 && canvas.width >= 320 && canvas.height >= 320) {
      const fallbackQuads = await scanQuadrantsInParallel(canvas, true, false);
      for (const v of fallbackQuads) found.add(v);
    }
    return Array.from(found);
  }

  // Standard B&W Fast Path (hardware BarcodeDetector + parallel worker fallback)
  let looksLikeSingleFullQr = false;
  if (nativeDetector) {
    try {
      const codes = await nativeDetector.detect(canvas);
      for (const code of codes) {
        if (code.rawValue) found.add(code.rawValue);
      }
      if (codes.length >= 4) {
        return Array.from(found);
      }
      if (
        codes.length === 1 &&
        codes[0].boundingBox &&
        codes[0].boundingBox.width > canvas.width * 0.56
      ) {
        looksLikeSingleFullQr = true;
      }
    } catch {
      // Fall through
    }
  }

  if (looksLikeSingleFullQr) {
    return Array.from(found);
  }

  if (tryQuadrants && canvas.width >= 320 && canvas.height >= 320) {
    const quadHits = await scanQuadrantsInParallel(canvas, false, true);
    for (const v of quadHits) found.add(v);
    if (found.size > 0) return Array.from(found);
  }

  const fullData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const singleHits = await workerPool.decode(fullData, false);
  for (const v of singleHits) found.add(v);
  return Array.from(found);
}

export async function decodeQrFromCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D
): Promise<string | null> {
  const all = await decodeAllQrsFromCanvas(canvas, ctx, false);
  return all[0] ?? null;
}