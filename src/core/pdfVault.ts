import pako from "pako";
import { computeCrc32Hex } from "./crc32";
import { decryptFromEnvelope, encryptToEnvelope } from "./cryptoEngine";
import { CompressionPolicy } from "../types/protocol";

const MAGIC_FQ4E = [0x46, 0x51, 0x34, 0x45]; // "FQ4E"
const ENVELOPE_HEADER_LEN = 36;
const PDF_COVER_OVERHEAD_BYTES = 2600;

const INCOMPRESSIBLE_EXTS = new Set([
  "mp4", "mkv", "webm", "mov", "avi", "m4v",
  "jpg", "jpeg", "png", "webp", "gif", "avif", "heic",
  "zip", "rar", "7z", "gz", "bz2", "xz", "zst", "apk", "jar",
  "mp3", "aac", "ogg", "opus", "m4a", "flac",
  "pdf", "docx", "xlsx", "pptx",
]);

export interface GeneratedPdfVault {
  blob: Blob;
  url: string;
  fileName: string;
  mimeType: string;
  originalSize: number;
  compressedSize: number;
  pdfSize: number;
  isCompressed: boolean;
  crc32: string;
  sessionId: string;
  encodeTimeSec: number;
}

export interface UnlockedPdfResult {
  blob: Blob;
  url: string;
  fileName: string;
  mimeType: string;
  size: number;
  checksumValid: boolean;
}

export interface PdfSizeEstimate {
  estimatedBytes: number;
  ratioText: string;
  note: string;
}

function toHex(num: number, width: number): string {
  return (num >>> 0).toString(16).toUpperCase().padStart(width, "0");
}

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function shouldSkipCompressionAuto(fileName: string, sizeBytes: number): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot >= 0) {
    const ext = fileName.slice(dot + 1).toLowerCase();
    if (INCOMPRESSIBLE_EXTS.has(ext)) return true;
  }
  return sizeBytes > 40 * 1024 * 1024;
}

export function estimateLockedPdfBytes(
  file: File,
  compressionPolicy: CompressionPolicy
): PdfSizeEstimate {
  const skip =
    compressionPolicy === "none" ||
    (compressionPolicy === "auto" && shouldSkipCompressionAuto(file.name, file.size));

  if (skip) {
    const estimatedBytes = file.size + PDF_COVER_OVERHEAD_BYTES;
    const ratio = (estimatedBytes / Math.max(1, file.size)).toFixed(2);
    return {
      estimatedBytes,
      ratioText: `~${ratio}x original`,
      note: "1.00x binary storage (~2.5 KB PDF cover overhead, zero video bloat).",
    };
  }

  // Typical Deflate reduction for text/code/documents is 45%-75%
  const estimatedBytes = Math.round(file.size * 0.45) + PDF_COVER_OVERHEAD_BYTES;
  const ratio = (estimatedBytes / Math.max(1, file.size)).toFixed(2);
  return {
    estimatedBytes,
    ratioText: `~${ratio}x original (smaller after Deflate)`,
    note: "Compressible file — Deflate shrinks data before AES-256 PDF packing.",
  };
}

function buildCoverPageContent(sessionId: string, envelopeSize: number): Uint8Array {
  const created = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const payloadLabel = formatSize(envelopeSize);

  // Neutral Elegance palette in PDF RGB (0..1):
  // Background #F6F0EA | Surface #FFFBF7 | Peach #FFDBBB | Stone #CCBEB1 | Taupe #997E67 | Espresso #664930
  const commands = [
    // Background fill
    "0.965 0.941 0.918 rg 0 0 595 420 re f",
    // Top Espresso header banner
    "0.400 0.286 0.188 rg 0 330 595 90 re f",
    // Header title (Warm Peach)
    "BT /F2 22 Tf 1.000 0.859 0.733 rg 40 378 Td (FileQR  |  Locked PDF Vault) Tj ET",
    // Header subtitle (Warm Stone)
    "BT /F1 11 Tf 0.800 0.745 0.694 rg 40 352 Td (AES-256-GCM Encrypted Offline Transfer  -  1.00x Compact Storage) Tj ET",
    // Inner card fill (#FFFBF7) and border (#CCBEB1)
    "0.996 0.984 0.969 rg 0.800 0.745 0.694 RG 1.5 w 36 72 523 234 re B",
    // Card heading (Espresso)
    "BT /F2 15 Tf 0.400 0.286 0.188 rg 58 274 Td (Protected File Inside This Document) Tj ET",
    // Instructions (Espresso)
    "BT /F1 11 Tf 0.400 0.286 0.188 rg 58 244 Td (This PDF carries an encrypted FileQR payload with zero video overhead.) Tj ET",
    "BT /F1 11 Tf 0.400 0.286 0.188 rg 58 218 Td (1. Open FileQR on Web, Windows Desktop, or Android.) Tj ET",
    "BT /F1 11 Tf 0.400 0.286 0.188 rg 58 196 Td (2. Go to the Receive tab and select Open Locked PDF.) Tj ET",
    "BT /F1 11 Tf 0.400 0.286 0.188 rg 58 174 Td (3. Enter the exact secret password word to decrypt and save the file.) Tj ET",
    // Highlight metadata box (Warm Peach fill + Taupe border)
    "1.000 0.859 0.733 rg 0.600 0.494 0.404 RG 1 w 58 94 479 56 re B",
    `BT /F2 10 Tf 0.400 0.286 0.188 rg 72 130 Td (${escapePdfText(
      `Vault ID: ${sessionId}   |   Protocol: FQR4-PDF   |   Encrypted Payload: ${payloadLabel}`
    )}) Tj ET`,
    `BT /F1 10 Tf 0.400 0.286 0.188 rg 72 109 Td (${escapePdfText(
      `Created: ${created}   |   Filename & contents stay hidden until unlocked`
    )}) Tj ET`,
    // Bottom footer bar (Muted Taupe)
    "0.600 0.494 0.404 rg 0 0 595 44 re f",
    "BT /F1 10 Tf 0.996 0.984 0.969 rg 40 18 Td (Do not re-print or convert this PDF to images; share the .pdf file directly to keep data intact.) Tj ET",
  ].join("\n");

  return new TextEncoder().encode(commands);
}

function buildPdf14Blob(envelope: Uint8Array, sessionId: string): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  let offset = 0;

  const pushBytes = (bytes: Uint8Array) => {
    parts.push(bytes);
    offset += bytes.length;
  };
  const pushStr = (s: string) => pushBytes(enc.encode(s));

  // PDF 1.4 header + binary marker comment
  pushStr("%PDF-1.4\n");
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets: number[] = new Array(8).fill(0);
  const pageContent = buildCoverPageContent(sessionId, envelope.length);

  // 1: Catalog
  offsets[1] = offset;
  pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R /FileQRVault 6 0 R >>\nendobj\n");

  // 2: Pages
  offsets[2] = offset;
  pushStr("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

  // 3: Page
  offsets[3] = offset;
  pushStr(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 420] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 7 0 R >>\nendobj\n"
  );

  // 4: Helvetica
  offsets[4] = offset;
  pushStr("4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  // 5: Helvetica-Bold
  offsets[5] = offset;
  pushStr("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n");

  // 6: Raw binary FQ4E encrypted stream (1.00x storage, zero Base64/Base45 expansion)
  offsets[6] = offset;
  pushStr(
    `6 0 obj\n<< /Type /EmbeddedFile /Subtype /application#2Foctet-stream /FileQR (FQR4-PDF) /Length ${envelope.length} >>\nstream\n`
  );
  pushBytes(envelope);
  pushStr("\nendstream\nendobj\n");

  // 7: Visual Cover Page Content Stream
  offsets[7] = offset;
  pushStr(`7 0 obj\n<< /Length ${pageContent.length} >>\nstream\n`);
  pushBytes(pageContent);
  pushStr("\nendstream\nendobj\n");

  // Cross-reference table
  const xrefOffset = offset;
  pushStr("xref\n0 8\n");
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i <= 7; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }

  pushStr(`trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}

export async function createLockedPdfVault(
  file: File,
  password: string,
  compressionPolicy: CompressionPolicy = "auto"
): Promise<GeneratedPdfVault> {
  const startedAt = performance.now();
  const trimmedPassword = password.trim();
  if (!trimmedPassword) {
    throw new Error("Please enter a secret password word to create a Locked PDF.");
  }

  const rawBuffer = new Uint8Array(await file.arrayBuffer());
  const crcHex = computeCrc32Hex(rawBuffer);
  const crcInt = parseInt(crcHex, 16) >>> 0;

  let payloadBytes: Uint8Array = rawBuffer;
  let isCompressed = false;

  const attemptDeflate =
    compressionPolicy === "max" ||
    compressionPolicy === "fast" ||
    (compressionPolicy === "auto" && !shouldSkipCompressionAuto(file.name, rawBuffer.length));

  if (attemptDeflate && rawBuffer.length > 0 && rawBuffer.length <= 50 * 1024 * 1024) {
    const level: 6 | 9 =
      compressionPolicy === "max" && rawBuffer.length <= 20 * 1024 * 1024 ? 9 : 6;
    const deflated = pako.deflate(rawBuffer, { level });
    if (deflated.length < rawBuffer.length * 0.99) {
      payloadBytes = deflated;
      isCompressed = true;
    }
  }

  const nameBytes = new TextEncoder().encode(file.name);
  const mimeBytes = new TextEncoder().encode(file.type || "application/octet-stream");
  const headerSize = 17 + nameBytes.length + mimeBytes.length;
  const innerContainer = new Uint8Array(headerSize + payloadBytes.length);

  innerContainer[0] = 0x46; // F
  innerContainer[1] = 0x51; // Q
  innerContainer[2] = 0x52; // R
  innerContainer[3] = 0x34; // 4
  innerContainer[4] = isCompressed ? 1 : 0;

  const view = new DataView(innerContainer.buffer);
  view.setUint32(5, crcInt, false);
  view.setUint32(9, payloadBytes.length, false);
  view.setUint16(13, nameBytes.length, false);
  view.setUint16(15, mimeBytes.length, false);

  innerContainer.set(nameBytes, 17);
  innerContainer.set(mimeBytes, 17 + nameBytes.length);
  innerContainer.set(payloadBytes, headerSize);

  const envelope = await encryptToEnvelope(innerContainer, trimmedPassword);
  const sessionId = toHex(Math.floor(Math.random() * 0xffff), 4);
  const blob = buildPdf14Blob(envelope, sessionId);

  const baseName = file.name.replace(/\.[^.]+$/, "") || "transfer";
  return {
    blob,
    url: URL.createObjectURL(blob),
    fileName: `${baseName}_FileQR.pdf`,
    mimeType: "application/pdf",
    originalSize: rawBuffer.length,
    compressedSize: payloadBytes.length,
    pdfSize: blob.size,
    isCompressed,
    crc32: crcHex,
    sessionId,
    encodeTimeSec: (performance.now() - startedAt) / 1000,
  };
}

function matchesAsciiAt(buf: Uint8Array, pos: number, text: string): boolean {
  if (pos < 0 || pos + text.length > buf.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (buf[pos + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

export async function extractEnvelopeFromPdf(file: File): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let fallbackSlice: Uint8Array | null = null;
  const maxStart = bytes.length - (ENVELOPE_HEADER_LEN + 16);

  for (let i = 0; i <= maxStart; i++) {
    if (
      bytes[i] !== MAGIC_FQ4E[0] ||
      bytes[i + 1] !== MAGIC_FQ4E[1] ||
      bytes[i + 2] !== MAGIC_FQ4E[2] ||
      bytes[i + 3] !== MAGIC_FQ4E[3]
    ) {
      continue;
    }

    const ciphertextLen = view.getUint32(i + 4, false);
    const totalLen = ENVELOPE_HEADER_LEN + ciphertextLen;
    if (ciphertextLen < 16 || i + totalLen > bytes.length) {
      continue;
    }

    // Strict match: preceded by PDF "stream\n" or "stream\r\n" and followed by "endstream"
    const precededByStream =
      matchesAsciiAt(bytes, i - 7, "stream\n") ||
      matchesAsciiAt(bytes, i - 8, "stream\r\n");

    let tail = i + totalLen;
    while (tail < bytes.length && (bytes[tail] === 0x0a || bytes[tail] === 0x0d)) {
      tail += 1;
    }
    const followedByEndstream = matchesAsciiAt(bytes, tail, "endstream");

    if (precededByStream && followedByEndstream) {
      return bytes.slice(i, i + totalLen);
    }

    if (!fallbackSlice) {
      fallbackSlice = bytes.slice(i, i + totalLen);
    }
  }

  if (fallbackSlice) {
    return fallbackSlice;
  }

  throw new Error(
    "No FileQR Locked Vault found in this PDF. Make sure it was generated by FileQR and not re-printed."
  );
}

export async function unlockPdfVault(
  envelope: Uint8Array,
  password: string
): Promise<UnlockedPdfResult> {
  const container = await decryptFromEnvelope(envelope, password);

  const validMagic =
    container.length >= 17 &&
    container[0] === 0x46 &&
    container[1] === 0x51 &&
    container[2] === 0x52 &&
    (container[3] === 0x33 || container[3] === 0x34);

  if (!validMagic) {
    throw new Error("Decrypted PDF container header is invalid.");
  }

  const compFlag = container[4];
  const view = new DataView(container.buffer, container.byteOffset, container.byteLength);
  const expectedCrcHex = toHex(view.getUint32(5, false), 8);
  const payloadLen = view.getUint32(9, false);
  const nameLen = view.getUint16(13, false);
  const mimeLen = view.getUint16(15, false);

  const headerEnd = 17 + nameLen + mimeLen;
  const fileName = new TextDecoder().decode(container.subarray(17, 17 + nameLen));
  const mimeType =
    new TextDecoder().decode(container.subarray(17 + nameLen, headerEnd)) ||
    "application/octet-stream";

  const payloadSlice = container.subarray(headerEnd, headerEnd + payloadLen);
  const finalBytes = compFlag === 1 ? pako.inflate(payloadSlice) : payloadSlice.slice();
  const actualCrc = computeCrc32Hex(finalBytes);

  const blob = new Blob([finalBytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);

  return {
    blob,
    url,
    fileName,
    mimeType,
    size: finalBytes.length,
    checksumValid: actualCrc === expectedCrcHex,
  };
}