import pako from "pako";
import { decodeBase45 } from "./base45";
import { computeCrc32Hex } from "./crc32";
import {
  createFountainSession,
  FountainReassembler,
  PROTOCOL_V3,
  PROTOCOL_V4,
} from "./fountainEngine";
import { ReceiveProgress } from "../types/protocol";

export { createFountainSession };

const PROTOCOL_V1 = "FQR1";
const PROTOCOL_V2 = "FQR2";

interface LegacyPacket {
  protocol: "FQR2" | "FQR1";
  sid: string;
  idx: number;
  tot: number;
  compFlag: string;
  crc: string;
  b45Name: string;
  b45Mime: string;
  payload: string;
}

function parseLegacyPacket(rawText: string): LegacyPacket | null {
  if (rawText.startsWith(PROTOCOL_V2) && rawText.length >= 35) {
    const sid = rawText.slice(4, 8);
    const idx = parseInt(rawText.slice(8, 13), 16);
    const tot = parseInt(rawText.slice(13, 18), 16);
    const compFlag = rawText.slice(18, 19);
    const crc = rawText.slice(19, 27);
    const nameLen = parseInt(rawText.slice(27, 31), 16);
    const mimeLen = parseInt(rawText.slice(31, 35), 16);

    if (
      !Number.isInteger(idx) ||
      !Number.isInteger(tot) ||
      !Number.isInteger(nameLen) ||
      !Number.isInteger(mimeLen) ||
      idx < 1 ||
      idx > tot ||
      35 + nameLen + mimeLen > rawText.length
    ) {
      return null;
    }

    const nameEnd = 35 + nameLen;
    const mimeEnd = nameEnd + mimeLen;
    return {
      protocol: "FQR2",
      sid,
      idx,
      tot,
      compFlag,
      crc,
      b45Name: rawText.slice(35, nameEnd),
      b45Mime: rawText.slice(nameEnd, mimeEnd),
      payload: rawText.slice(mimeEnd),
    };
  }

  if (rawText.startsWith(`${PROTOCOL_V1}|`)) {
    const parts = rawText.split("|");
    if (parts.length !== 8) return null;
    const [, sid, indexPart, compFlag, crc, b45Name, b45Mime, payload] = parts;
    const [idxStr, totStr] = indexPart.split("/");
    const idx = Number(idxStr);
    const tot = Number(totStr);
    if (!Number.isInteger(idx) || !Number.isInteger(tot) || idx < 1 || idx > tot) {
      return null;
    }
    return { protocol: "FQR1", sid, idx, tot, compFlag, crc, b45Name, b45Mime, payload };
  }

  return null;
}

export class PacketReassembler {
  private activeMode: "none" | "fountain" | "legacy" = "none";
  private fountain = new FountainReassembler();

  private sessionId: string | null = null;
  private protocol: "FQR2" | "FQR1" = "FQR2";
  private totalChunks = 0;
  private compFlag = "R";
  private expectedCrc = "";
  private fileName = "transfer.bin";
  private mimeType = "application/octet-stream";
  private chunks = new Map<number, string>();
  private completedResult: ReceiveProgress["reconstructedFile"] | undefined;
  private checksumValid: boolean | null = null;

  public reset(): void {
    this.fountain.reset();
    this.resetLegacy();
    this.activeMode = "none";
  }

  private resetLegacy(): void {
    if (this.completedResult?.url) {
      URL.revokeObjectURL(this.completedResult.url);
    }
    this.sessionId = null;
    this.totalChunks = 0;
    this.chunks.clear();
    this.completedResult = undefined;
    this.checksumValid = null;
  }

  public ingestPacket(rawText: string): ReceiveProgress | null {
    if (rawText.startsWith(PROTOCOL_V4) || rawText.startsWith(PROTOCOL_V3)) {
      if (this.activeMode === "legacy") this.resetLegacy();
      this.activeMode = "fountain";
      return this.fountain.ingestPacket(rawText);
    }

    const parsed = parseLegacyPacket(rawText);
    if (!parsed) return null;

    if (this.activeMode === "fountain") this.fountain.reset();
    this.activeMode = "legacy";

    if (this.sessionId !== parsed.sid) {
      this.resetLegacy();
      this.sessionId = parsed.sid;
      this.protocol = parsed.protocol;
      this.totalChunks = parsed.tot;
      this.compFlag = parsed.compFlag;
      this.expectedCrc = parsed.crc;
      try {
        this.fileName = new TextDecoder().decode(decodeBase45(parsed.b45Name));
        this.mimeType = new TextDecoder().decode(decodeBase45(parsed.b45Mime));
      } catch {
        this.fileName = "transfer.bin";
        this.mimeType = "application/octet-stream";
      }
    }

    if (!this.chunks.has(parsed.idx)) {
      this.chunks.set(parsed.idx, parsed.payload);
    }

    if (this.chunks.size === this.totalChunks && !this.completedResult) {
      this.finalizeLegacy();
    }

    return this.getProgress();
  }

  public async unlockWithPassword(password: string): Promise<ReceiveProgress | null> {
    if (this.activeMode !== "fountain") {
      return this.getProgress();
    }
    return this.fountain.unlockWithPassword(password);
  }

  private finalizeLegacy(): void {
    try {
      let fullB45 = "";
      for (let i = 1; i <= this.totalChunks; i++) {
        fullB45 += this.chunks.get(i) ?? "";
      }
      const compressedBytes = decodeBase45(fullB45);
      const finalBytes =
        this.compFlag === "Z" ? pako.inflate(compressedBytes) : compressedBytes;

      const actualCrc = computeCrc32Hex(finalBytes);
      this.checksumValid = actualCrc === this.expectedCrc;

      const blob = new Blob([finalBytes as BlobPart], { type: this.mimeType });
      const url = URL.createObjectURL(blob);

      this.completedResult = {
        blob,
        url,
        fileName: this.fileName,
        size: finalBytes.length,
      };
    } catch {
      this.checksumValid = false;
    }
  }

  public getProgress(): ReceiveProgress | null {
    if (this.activeMode === "fountain") {
      return this.fountain.getProgress();
    }
    if (!this.sessionId) return null;
    const missingIndices: number[] = [];
    for (let i = 1; i <= this.totalChunks && missingIndices.length < 20; i++) {
      if (!this.chunks.has(i)) missingIndices.push(i);
    }
    return {
      sessionId: this.sessionId,
      fileName: this.fileName,
      mimeType: this.mimeType,
      totalChunks: this.totalChunks,
      receivedCount: this.chunks.size,
      missingIndices,
      isComplete: this.chunks.size === this.totalChunks,
      checksumValid: this.checksumValid,
      protocol: this.protocol,
      reconstructedFile: this.completedResult,
    };
  }
}