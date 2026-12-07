import QRCode from "qrcode";
import { QrColorMode, QrEcLevel } from "../types/protocol";

export type { QrColorMode, QrEcLevel };

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;

function getScratch(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement("canvas");
    scratchCtx = scratchCanvas.getContext("2d");
  }
  if (!scratchCtx) throw new Error("Could not initialize scratch 2D canvas.");
  return { canvas: scratchCanvas, ctx: scratchCtx };
}

function createQrSafe(text: string, ecLevel: QrEcLevel = "L") {
  const order: QrEcLevel[] =
    ecLevel === "H"
      ? ["H", "Q", "M", "L"]
      : ecLevel === "Q"
        ? ["Q", "M", "L"]
        : ecLevel === "M"
          ? ["M", "L"]
          : ["L"];

  for (const level of order) {
    try {
      return QRCode.create(text, { errorCorrectionLevel: level });
    } catch {
      // Automatically step down EC level if a manual high-density override exceeds QR V40 limit
    }
  }
  return QRCode.create(text, { errorCorrectionLevel: "L" });
}

export function measureQrModules(sampleText: string, ecLevel: QrEcLevel = "L"): number {
  const qr = createQrSafe(sampleText, ecLevel);
  return qr.modules.size;
}

export function drawFastQrToRect(
  targetCtx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  boxSize: number,
  quietModules = 3,
  ecLevel: QrEcLevel = "L"
): void {
  const qr = createQrSafe(text, ecLevel);
  const modCount = qr.modules.size;
  const totalMods = modCount + quietModules * 2;
  const { canvas, ctx } = getScratch();

  if (canvas.width !== totalMods || canvas.height !== totalMods) {
    canvas.width = totalMods;
    canvas.height = totalMods;
  }

  const imgData = ctx.createImageData(totalMods, totalMods);
  const px = imgData.data;
  px.fill(255);

  const modData = qr.modules.data;
  for (let r = 0; r < modCount; r++) {
    const destRow = (r + quietModules) * totalMods;
    const srcRow = r * modCount;
    for (let c = 0; c < modCount; c++) {
      if (modData[srcRow + c]) {
        const idx = (destRow + c + quietModules) * 4;
        px[idx] = 0;
        px[idx + 1] = 0;
        px[idx + 2] = 0;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const scale = Math.max(1, Math.floor(boxSize / totalMods));
  const drawSize = totalMods * scale;
  const offset = Math.floor((boxSize - drawSize) / 2);

  targetCtx.fillStyle = "#ffffff";
  targetCtx.fillRect(x, y, boxSize, boxSize);
  targetCtx.imageSmoothingEnabled = false;
  targetCtx.drawImage(canvas, x + offset, y + offset, drawSize, drawSize);
}

export function drawFastRgbQrToRect(
  targetCtx: CanvasRenderingContext2D,
  texts: [string | null, string | null, string | null],
  x: number,
  y: number,
  boxSize: number,
  quietModules = 3,
  ecLevel: QrEcLevel = "L"
): void {
  const [rText, gText, bText] = texts;
  if (!rText && !gText && !bText) {
    targetCtx.fillStyle = "#ffffff";
    targetCtx.fillRect(x, y, boxSize, boxSize);
    return;
  }

  if (rText && !gText && !bText) {
    drawFastQrToRect(targetCtx, rText, x, y, boxSize, quietModules, ecLevel);
    return;
  }

  const qrs = [
    rText ? createQrSafe(rText, ecLevel) : null,
    gText ? createQrSafe(gText, ecLevel) : null,
    bText ? createQrSafe(bText, ecLevel) : null,
  ];

  let modCount = 0;
  for (const qr of qrs) {
    if (qr && qr.modules.size > modCount) modCount = qr.modules.size;
  }

  const totalMods = modCount + quietModules * 2;
  const { canvas, ctx } = getScratch();
  if (canvas.width !== totalMods || canvas.height !== totalMods) {
    canvas.width = totalMods;
    canvas.height = totalMods;
  }

  const imgData = ctx.createImageData(totalMods, totalMods);
  const px = imgData.data;
  px.fill(255);

  for (let ch = 0; ch < 3; ch++) {
    const qr = qrs[ch];
    if (!qr) continue;
    const size = qr.modules.size;
    const pad = Math.floor((modCount - size) / 2);
    const modData = qr.modules.data;
    for (let r = 0; r < size; r++) {
      const destRow = (r + quietModules + pad) * totalMods;
      const srcRow = r * size;
      for (let c = 0; c < size; c++) {
        if (modData[srcRow + c]) {
          const idx = (destRow + c + quietModules + pad) * 4;
          px[idx + ch] = 0;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const rawScale = Math.floor(boxSize / totalMods);
  const scale = rawScale >= 2 ? rawScale - (rawScale % 2) : 1;
  const drawSize = totalMods * scale;
  const destX = (x + Math.floor((boxSize - drawSize) / 2)) & ~1;
  const destY = (y + Math.floor((boxSize - drawSize) / 2)) & ~1;

  targetCtx.fillStyle = "#ffffff";
  targetCtx.fillRect(x, y, boxSize, boxSize);
  targetCtx.imageSmoothingEnabled = false;
  targetCtx.drawImage(canvas, destX, destY, drawSize, drawSize);
}

export function drawQrGridFrame(
  ctx: CanvasRenderingContext2D,
  getPacket: (index: number) => string | null,
  startIdx: number,
  gridSize: 1 | 2,
  colorMode: QrColorMode,
  squareSize: number,
  footerHeight = 0,
  footerText?: string,
  ecLevel: QrEcLevel = "L"
): void {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, squareSize, squareSize + footerHeight);

  const channelsPerCell = colorMode === "rgb" ? 3 : 1;

  if (gridSize === 1) {
    if (colorMode === "rgb") {
      drawFastRgbQrToRect(
        ctx,
        [getPacket(startIdx), getPacket(startIdx + 1), getPacket(startIdx + 2)],
        0,
        0,
        squareSize,
        4,
        ecLevel
      );
    } else {
      const pkt = getPacket(startIdx);
      if (pkt) drawFastQrToRect(ctx, pkt, 0, 0, squareSize, 4, ecLevel);
    }
  } else {
    const gap = colorMode === "rgb" ? 8 : Math.max(6, Math.floor(squareSize * 0.01)) & ~1;
    const cellSize = Math.floor((squareSize - gap * 3) / 2) & ~1;

    for (let slot = 0; slot < 4; slot++) {
      const baseIdx = startIdx + slot * channelsPerCell;
      const col = slot % 2;
      const row = Math.floor(slot / 2);
      const x = gap + col * (cellSize + gap);
      const y = gap + row * (cellSize + gap);

      if (colorMode === "rgb") {
        drawFastRgbQrToRect(
          ctx,
          [getPacket(baseIdx), getPacket(baseIdx + 1), getPacket(baseIdx + 2)],
          x,
          y,
          cellSize,
          3,
          ecLevel
        );
      } else {
        const pkt = getPacket(baseIdx);
        if (pkt) drawFastQrToRect(ctx, pkt, x, y, cellSize, 3, ecLevel);
      }
    }
  }

  if (footerHeight > 0 && footerText) {
    ctx.fillStyle = "#695340";
    ctx.fillRect(0, squareSize, squareSize, footerHeight);
    ctx.fillStyle = "#FFDBBB";
    ctx.font = `bold ${Math.max(15, Math.floor(footerHeight * 0.44))}px monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(footerText, squareSize / 2, squareSize + footerHeight / 2);
  }
}