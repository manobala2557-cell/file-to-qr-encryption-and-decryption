export type QrColorMode = "rgb" | "bw";
export type QrEcLevel = "L" | "M" | "Q" | "H";
export type VideoSizeMode = "compact" | "clarity";
export type CompressionPolicy = "auto" | "max" | "fast" | "none";
export type CodecPreference = "av1" | "vp9" | "h264";

export type FileCategory = "compressible" | "compressed-media" | "binary-app";
export type TransferMethod = "video-file" | "screen-scan" | "camera-scan";
export type EncodingPriority = "smallest" | "balanced" | "high-quality";

export interface EncodedSession {
  sessionId: string;
  fileName: string;
  mimeType: string;
  originalSize: number;
  compressedSize: number;
  crc32: string;
  blockCount: number;
  blockSize: number;
  isCompressed: boolean;
  isPasswordProtected: boolean;
  getDropletPacket: (dropletId: number) => string;
}

export interface ReceiveProgress {
  sessionId: string;
  fileName: string;
  mimeType: string;
  totalChunks: number;
  receivedCount: number;
  missingIndices: number[];
  isComplete: boolean;
  checksumValid: boolean | null;
  requiresPassword?: boolean;
  isLocked?: boolean;
  pendingDroplets?: number;
  dropletsRead?: number;
  protocol?: "FQR4-LOCKED" | "FQR3-LT" | "FQR2" | "FQR1";
  reconstructedFile?: {
    blob: Blob;
    url: string;
    fileName: string;
    size: number;
  };
}