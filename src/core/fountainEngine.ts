import pako from "pako";
import { encodeBase45, decodeBase45 } from "./base45";
import { computeCrc32Hex } from "./crc32";
import {
  decryptFromEnvelope,
  encryptToEnvelope,
  extractEncryptedEnvelope,
} from "./cryptoEngine";
import {
  CompressionPolicy,
  EncodedSession,
  ReceiveProgress,
} from "../types/protocol";

export const PROTOCOL_V3 = "FQR3";
export const PROTOCOL_V4 = "FQR4";
const HEADER_LEN = 23; // FQR4(4) + SID(4) + K(5) + BS(4) + DID(6)

const INCOMPRESSIBLE_EXTS = new Set([
  "mp4", "mkv", "webm", "mov", "avi", "m4v",
  "jpg", "jpeg", "png", "webp", "gif", "avif", "heic",
  "zip", "rar", "7z", "gz", "bz2", "xz", "zst", "apk", "jar",
  "mp3", "aac", "ogg", "opus", "m4a", "flac",
  "pdf", "docx", "xlsx", "pptx",
]);

function toHex(num: number, width: number): string {
  return (num >>> 0).toString(16).toUpperCase().padStart(width, "0");
}

function intLog2(n: number): number {
  return n <= 1 ? 0 : 31 - Math.clz32(n >>> 0);
}

function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const cdfCache = new Map<number, { cdf: Uint32Array; total: number }>();

function getRobustSolitonCdf(K: number): { cdf: Uint32Array; total: number } {
  const cached = cdfCache.get(K);
  if (cached) return cached;

  const S = 1_000_000;
  const R = Math.max(1, Math.min(K, Math.floor((Math.sqrt(K) * (intLog2(K) + 1)) / 8)));
  const spike = Math.max(2, Math.min(K, Math.floor(K / R)));

  const cdf = new Uint32Array(K + 1);
  let total = 0;

  const w1 = Math.max(1, Math.floor(S / K)) + Math.floor((S * R) / K) + 30_000;
  total += w1;
  cdf[1] = total;

  for (let d = 2; d <= K; d++) {
    let w = Math.floor(S / (d * (d - 1)));
    if (d < spike) {
      w += Math.floor((S * R) / (d * K));
    } else if (d === spike) {
      w += Math.floor((S * R * 693 * (intLog2(R) + 2)) / (1000 * K));
    }
    total += w;
    cdf[d] = total;
  }

  const entry = { cdf, total };
  if (cdfCache.size > 16) cdfCache.clear();
  cdfCache.set(K, entry);
  return entry;
}

function sampleDegree(K: number, nextU32: () => number): number {
  if (K <= 1) return 1;
  const { cdf, total } = getRobustSolitonCdf(K);
  const target = nextU32() % total;

  let lo = 1;
  let hi = K;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cdf[mid] > target) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

export function selectBlockIndices(K: number, dropletId: number): number[] {
  if (K <= 1) return [0];
  if (dropletId < K) return [dropletId];

  const seed = (Math.imul(dropletId + 1, 2654435761) ^ Math.imul(K, 0x9e3779b9)) >>> 0;
  const nextU32 = createPrng(seed);
  const deg = Math.min(K, sampleDegree(K, nextU32));

  if (deg === 1) return [nextU32() % K];
  if (deg === K) {
    const all = new Array<number>(K);
    for (let i = 0; i < K; i++) all[i] = i;
    return all;
  }

  const picked = new Set<number>();
  if (deg <= K / 2) {
    while (picked.size < deg) picked.add(nextU32() % K);
    return Array.from(picked);
  } else {
    const excludeCount = K - deg;
    while (picked.size < excludeCount) picked.add(nextU32() % K);
    const result: number[] = [];
    for (let i = 0; i < K; i++) {
      if (!picked.has(i)) result.push(i);
    }
    return result;
  }
}

function shouldSkipCompressionAuto(fileName: string, sizeBytes: number): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot >= 0) {
    const ext = fileName.slice(dot + 1).toLowerCase();
    if (INCOMPRESSIBLE_EXTS.has(ext)) return true;
  }
  return sizeBytes > 25 * 1024 * 1024;
}

function xorInto(target: Uint8Array, source: Uint8Array): void {
  const len = target.length;
  for (let i = 0; i < len; i++) {
    target[i] ^= source[i];
  }
}

export async function createFountainSession(
  file: File,
  chunkCharSize = 1800,
  compressionPolicy: CompressionPolicy = "auto",
  password = ""
): Promise<EncodedSession> {
  const trimmedPassword = password.trim();
  const isPasswordProtected = trimmedPassword.length > 0;
  const rawBuffer = new Uint8Array(await file.arrayBuffer());
  const crcHex = computeCrc32Hex(rawBuffer);
  const crcInt = parseInt(crcHex, 16) >>> 0;

  let payloadBytes: Uint8Array = rawBuffer;
  let isCompressed = false;

  const attemptDeflate =
    compressionPolicy === "max" ||
    compressionPolicy === "fast" ||
    (compressionPolicy === "auto" && !shouldSkipCompressionAuto(file.name, rawBuffer.length));

  if (attemptDeflate && rawBuffer.length > 0 && rawBuffer.length <= 40 * 1024 * 1024) {
    const level: 6 | 9 =
      compressionPolicy === "max"
        ? rawBuffer.length <= 20 * 1024 * 1024
          ? 9
          : 6
        : compressionPolicy === "auto" && rawBuffer.length <= 10 * 1024 * 1024
          ? 9
          : 6;

    const deflated = pako.deflate(rawBuffer, { level });
    if (deflated.length < rawBuffer.length * 0.99) {
      payloadBytes = deflated;
      isCompressed = true;
    }
  }

  const nameBytes = new TextEncoder().encode(file.name);
  const mimeBytes = new TextEncoder().encode(file.type || "application/octet-stream");

  const headerSize = 17 + nameBytes.length + mimeBytes.length;
  const innerLen = headerSize + payloadBytes.length;
  const innerContainer = new Uint8Array(innerLen);
  innerContainer[0] = 0x46; // F
  innerContainer[1] = 0x51; // Q
  innerContainer[2] = 0x52; // R
  innerContainer[3] = isPasswordProtected ? 0x34 : 0x33; // '4' or '3'
  innerContainer[4] = isCompressed ? 1 : 0;

  const view = new DataView(innerContainer.buffer);
  view.setUint32(5, crcInt, false);
  view.setUint32(9, payloadBytes.length, false);
  view.setUint16(13, nameBytes.length, false);
  view.setUint16(15, mimeBytes.length, false);

  innerContainer.set(nameBytes, 17);
  innerContainer.set(mimeBytes, 17 + nameBytes.length);
  innerContainer.set(payloadBytes, headerSize);

  const wirePayload = isPasswordProtected
    ? await encryptToEnvelope(innerContainer, trimmedPassword)
    : innerContainer;

  const usableChars = Math.max(180, chunkCharSize - HEADER_LEN);
  let blockSize = Math.floor(usableChars / 3) * 2;
  if (wirePayload.length < blockSize) {
    blockSize = Math.max(32, Math.ceil(wirePayload.length / 2) * 2);
  }
  blockSize = Math.min(65534, blockSize);

  const blockCount = Math.max(1, Math.ceil(wirePayload.length / blockSize));
  const paddedLen = blockCount * blockSize;

  const container = new Uint8Array(paddedLen);
  container.set(wirePayload, 0);

  const sessionId = toHex(Math.floor(Math.random() * 0xffff), 4);
  const protocolTag = isPasswordProtected ? PROTOCOL_V4 : PROTOCOL_V3;
  const staticPrefix =
    protocolTag + sessionId + toHex(blockCount, 5) + toHex(blockSize, 4);
  const scratch = new Uint8Array(blockSize);

  const getDropletPacket = (dropletId: number): string => {
    const safeDid = Math.max(0, dropletId & 0xffffff);
    const indices = selectBlockIndices(blockCount, safeDid);

    if (indices.length === 1) {
      const start = indices[0] * blockSize;
      const blockView = container.subarray(start, start + blockSize);
      return staticPrefix + toHex(safeDid, 6) + encodeBase45(blockView);
    }

    scratch.fill(0);
    for (let j = 0; j < indices.length; j++) {
      const start = indices[j] * blockSize;
      for (let b = 0; b < blockSize; b++) {
        scratch[b] ^= container[start + b];
      }
    }
    return staticPrefix + toHex(safeDid, 6) + encodeBase45(scratch);
  };

  return {
    sessionId,
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    originalSize: rawBuffer.length,
    compressedSize: payloadBytes.length,
    crc32: crcHex,
    blockCount,
    blockSize,
    isCompressed,
    isPasswordProtected,
    getDropletPacket,
  };
}

interface PendingDroplet {
  indices: Set<number>;
  data: Uint8Array;
}

export class FountainReassembler {
  private protocolTag: typeof PROTOCOL_V3 | typeof PROTOCOL_V4 = PROTOCOL_V4;
  private sessionId: string | null = null;
  private blockCount = 0;
  private blockSize = 0;
  private fileName = "Receiving LT Stream...";
  private mimeType = "application/octet-stream";

  private solved: Array<Uint8Array | null> = [];
  private solvedCount = 0;
  private dropletsRead = 0;
  private seenDroplets = new Set<number>();
  private pendingSet = new Set<PendingDroplet>();
  private blockToPending = new Map<number, Set<PendingDroplet>>();

  private requiresPassword = false;
  private isLocked = false;
  private lockedEnvelope: Uint8Array | null = null;
  private completedResult: ReceiveProgress["reconstructedFile"] | undefined;
  private checksumValid: boolean | null = null;

  public reset(): void {
    if (this.completedResult?.url) {
      URL.revokeObjectURL(this.completedResult.url);
    }
    this.protocolTag = PROTOCOL_V4;
    this.sessionId = null;
    this.blockCount = 0;
    this.blockSize = 0;
    this.fileName = "Receiving LT Stream...";
    this.mimeType = "application/octet-stream";
    this.solved = [];
    this.solvedCount = 0;
    this.dropletsRead = 0;
    this.seenDroplets.clear();
    this.pendingSet.clear();
    this.blockToPending.clear();
    this.requiresPassword = false;
    this.isLocked = false;
    this.lockedEnvelope = null;
    this.completedResult = undefined;
    this.checksumValid = null;
  }

  public ingestPacket(rawText: string): ReceiveProgress | null {
    const isV4 = rawText.startsWith(PROTOCOL_V4);
    const isV3 = rawText.startsWith(PROTOCOL_V3);
    if ((!isV4 && !isV3) || rawText.length <= HEADER_LEN) {
      return null;
    }

    const tag: typeof PROTOCOL_V3 | typeof PROTOCOL_V4 = isV4 ? PROTOCOL_V4 : PROTOCOL_V3;
    const sid = rawText.slice(4, 8);
    const k = parseInt(rawText.slice(8, 13), 16);
    const bs = parseInt(rawText.slice(13, 17), 16);
    const did = parseInt(rawText.slice(17, 23), 16);

    if (
      !Number.isInteger(k) ||
      !Number.isInteger(bs) ||
      !Number.isInteger(did) ||
      k < 1 ||
      bs < 16 ||
      did < 0
    ) {
      return null;
    }

    if (
      this.sessionId !== sid ||
      this.blockCount !== k ||
      this.blockSize !== bs ||
      this.protocolTag !== tag
    ) {
      this.reset();
      this.protocolTag = tag;
      this.sessionId = sid;
      this.blockCount = k;
      this.blockSize = bs;
      this.requiresPassword = tag === PROTOCOL_V4;
      this.fileName =
        tag === PROTOCOL_V4
          ? `Locked Session ${sid} (${k} blocks)`
          : `Session ${sid} (${k} blocks)`;
      this.solved = new Array<Uint8Array | null>(k).fill(null);
    }

    if (this.completedResult || this.lockedEnvelope || this.seenDroplets.has(did)) {
      return this.getProgress();
    }

    let payloadBytes: Uint8Array;
    try {
      payloadBytes = decodeBase45(rawText.slice(HEADER_LEN));
    } catch {
      return this.getProgress();
    }

    if (payloadBytes.length !== this.blockSize) {
      return this.getProgress();
    }

    this.seenDroplets.add(did);
    this.dropletsRead += 1;

    const indices = selectBlockIndices(this.blockCount, did);
    const buf = new Uint8Array(payloadBytes);
    const remaining = new Set<number>();

    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const existing = this.solved[idx];
      if (existing) {
        xorInto(buf, existing);
      } else {
        remaining.add(idx);
      }
    }

    if (remaining.size === 1) {
      const singleIdx = remaining.values().next().value as number;
      this.solveCascade(singleIdx, buf);
    } else if (remaining.size > 1) {
      const droplet: PendingDroplet = { indices: remaining, data: buf };
      this.pendingSet.add(droplet);
      for (const idx of remaining) {
        let bucket = this.blockToPending.get(idx);
        if (!bucket) {
          bucket = new Set<PendingDroplet>();
          this.blockToPending.set(idx, bucket);
        }
        bucket.add(droplet);
      }
    }

    if (
      this.solvedCount === this.blockCount &&
      !this.completedResult &&
      !this.lockedEnvelope
    ) {
      this.assembleCompletedBlocks();
    }

    return this.getProgress();
  }

  private solveCascade(firstIdx: number, firstData: Uint8Array): void {
    const queue: Array<[number, Uint8Array]> = [[firstIdx, firstData]];

    while (queue.length > 0) {
      const [idx, data] = queue.shift()!;
      if (this.solved[idx] !== null) continue;

      this.solved[idx] = data;
      this.solvedCount += 1;

      if (idx === 0 && this.protocolTag === PROTOCOL_V3) {
        this.tryParsePreviewHeader(data);
      }

      const dependents = this.blockToPending.get(idx);
      if (!dependents) continue;

      this.blockToPending.delete(idx);
      for (const droplet of dependents) {
        droplet.indices.delete(idx);
        xorInto(droplet.data, data);

        if (droplet.indices.size === 1) {
          const lastIdx = droplet.indices.values().next().value as number;
          this.pendingSet.delete(droplet);
          const lastBucket = this.blockToPending.get(lastIdx);
          if (lastBucket) {
            lastBucket.delete(droplet);
            if (lastBucket.size === 0) this.blockToPending.delete(lastIdx);
          }
          queue.push([lastIdx, droplet.data]);
        } else if (droplet.indices.size === 0) {
          this.pendingSet.delete(droplet);
        }
      }
    }
  }

  private tryParsePreviewHeader(block0: Uint8Array): void {
    if (
      block0.length < 17 ||
      block0[0] !== 0x46 ||
      block0[1] !== 0x51 ||
      block0[2] !== 0x52 ||
      block0[3] !== 0x33
    ) {
      return;
    }
    const view = new DataView(block0.buffer, block0.byteOffset, block0.byteLength);
    const nameLen = view.getUint16(13, false);
    const mimeLen = view.getUint16(15, false);
    if (17 + nameLen + mimeLen <= block0.length) {
      try {
        this.fileName = new TextDecoder().decode(block0.subarray(17, 17 + nameLen));
        this.mimeType = new TextDecoder().decode(
          block0.subarray(17 + nameLen, 17 + nameLen + mimeLen)
        );
      } catch {
        // Defer full parse to finalization
      }
    }
  }

  private assembleCompletedBlocks(): void {
    try {
      const totalBytes = this.blockCount * this.blockSize;
      const container = new Uint8Array(totalBytes);
      for (let i = 0; i < this.blockCount; i++) {
        const blk = this.solved[i];
        if (!blk) throw new Error("Incomplete block set");
        container.set(blk, i * this.blockSize);
      }

      this.solved = [];
      this.pendingSet.clear();
      this.blockToPending.clear();

      if (this.protocolTag === PROTOCOL_V4) {
        this.lockedEnvelope = extractEncryptedEnvelope(container);
        this.requiresPassword = true;
        this.isLocked = true;
        this.fileName = `Locked Transfer (${this.sessionId}) — Password Required`;
        return;
      }

      this.finalizePlainContainer(container);
    } catch {
      this.checksumValid = false;
    }
  }

  public async unlockWithPassword(password: string): Promise<ReceiveProgress | null> {
    if (!this.lockedEnvelope) {
      return this.getProgress();
    }

    const plainContainer = await decryptFromEnvelope(this.lockedEnvelope, password);
    this.finalizePlainContainer(plainContainer);
    this.isLocked = false;
    this.lockedEnvelope = null;
    return this.getProgress();
  }

  private finalizePlainContainer(container: Uint8Array): void {
    const validMagic =
      container.length >= 17 &&
      container[0] === 0x46 &&
      container[1] === 0x51 &&
      container[2] === 0x52 &&
      (container[3] === 0x33 || container[3] === 0x34);

    if (!validMagic) {
      throw new Error("Invalid FileQR inner container header.");
    }

    const compFlag = container[4];
    const view = new DataView(container.buffer, container.byteOffset, container.byteLength);
    const expectedCrcHex = toHex(view.getUint32(5, false), 8);
    const payloadLen = view.getUint32(9, false);
    const nameLen = view.getUint16(13, false);
    const mimeLen = view.getUint16(15, false);

    const headerEnd = 17 + nameLen + mimeLen;
    this.fileName = new TextDecoder().decode(container.subarray(17, 17 + nameLen));
    this.mimeType = new TextDecoder().decode(
      container.subarray(17 + nameLen, headerEnd)
    );

    const payloadSlice = container.subarray(headerEnd, headerEnd + payloadLen);
    const finalBytes = compFlag === 1 ? pako.inflate(payloadSlice) : payloadSlice.slice();

    const actualCrc = computeCrc32Hex(finalBytes);
    this.checksumValid = actualCrc === expectedCrcHex;

    const blob = new Blob([finalBytes as BlobPart], { type: this.mimeType });
    const url = URL.createObjectURL(blob);

    this.completedResult = {
      blob,
      url,
      fileName: this.fileName,
      size: finalBytes.length,
    };
  }

  public getProgress(): ReceiveProgress | null {
    if (!this.sessionId) return null;

    const missingIndices: number[] = [];
    if (!this.completedResult && !this.lockedEnvelope && this.solved.length === this.blockCount) {
      for (let i = 0; i < this.blockCount && missingIndices.length < 20; i++) {
        if (!this.solved[i]) missingIndices.push(i + 1);
      }
    }

    return {
      sessionId: this.sessionId,
      fileName: this.fileName,
      mimeType: this.mimeType,
      totalChunks: this.blockCount,
      receivedCount: this.solvedCount,
      missingIndices,
      isComplete: this.solvedCount === this.blockCount,
      checksumValid: this.checksumValid,
      requiresPassword: this.requiresPassword,
      isLocked: this.isLocked,
      pendingDroplets: this.pendingSet.size,
      dropletsRead: this.dropletsRead,
      protocol: this.protocolTag === PROTOCOL_V4 ? "FQR4-LOCKED" : "FQR3-LT",
      reconstructedFile: this.completedResult,
    };
  }
}