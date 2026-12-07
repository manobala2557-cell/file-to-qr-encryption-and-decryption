import { Muxer, ArrayBufferTarget } from "mp4-muxer";
import { drawQrGridFrame, measureQrModules } from "./qrRenderer";
import {
  CodecPreference,
  EncodedSession,
  QrColorMode,
  QrEcLevel,
  VideoSizeMode,
} from "../types/protocol";

export type { VideoSizeMode };

export interface QrVideoOptions {
  fps?: number;
  redundancyPct?: number;
  gridSize?: 1 | 2;
  colorMode?: QrColorMode;
  sizeMode?: VideoSizeMode;
  ecLevel?: QrEcLevel;
  codecPreference?: CodecPreference;
  keyFrameInterval?: number;
  pxPerMod?: number;
  bitrateScale?: number;
  onProgress?: (renderedFrames: number, totalFrames: number) => void;
  signal?: AbortSignal;
}

export interface GeneratedQrVideo {
  blob: Blob;
  url: string;
  fileName: string;
  mimeType: string;
  durationSec: number;
  renderTimeSec: number;
  engine: string;
  gridSize: 1 | 2;
  colorMode: QrColorMode;
  dropletsPerFrame: number;
  videoFrames: number;
  resolution: string;
}

interface CanvasVideoTrack extends MediaStreamTrack {
  requestFrame?: () => void;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Video generation cancelled."));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new Error("Video generation cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function computeTargetDimensions(
  session: EncodedSession,
  gridSize: 1 | 2,
  colorMode: QrColorMode,
  sizeMode: VideoSizeMode,
  ecLevel: QrEcLevel,
  pxPerModOverride?: number
): { squareSize: number; footerHeight: number } {
  const modCount = measureQrModules(session.getDropletPacket(0), ecLevel);
  const quiet = gridSize === 2 ? 3 : 4;
  const totalMods = modCount + quiet * 2;

  let pxPerMod =
    pxPerModOverride ??
    (colorMode === "rgb"
      ? sizeMode === "compact"
        ? 4
        : 6
      : sizeMode === "compact"
        ? 3
        : 5);

  if (colorMode === "rgb") {
    pxPerMod = Math.max(2, pxPerMod - (pxPerMod % 2));
  } else {
    pxPerMod = Math.max(2, pxPerMod);
  }

  const calcRaw = (ppm: number) =>
    gridSize === 2 ? totalMods * ppm * 2 + 24 : totalMods * ppm;

  let rawDim = calcRaw(pxPerMod);
  while (rawDim > 1440 && pxPerMod > (colorMode === "rgb" ? 4 : 3)) {
    pxPerMod -= colorMode === "rgb" ? 2 : 1;
    rawDim = calcRaw(pxPerMod);
  }

  const clamped = Math.max(320, Math.min(1440, rawDim));
  const squareSize = Math.ceil(clamped / 16) * 16;
  const footerHeight = sizeMode === "compact" ? 0 : 48;
  return { squareSize, footerHeight };
}

function computeTargetBitrate(
  fps: number,
  gridSize: 1 | 2,
  colorMode: QrColorMode,
  sizeMode: VideoSizeMode,
  bitrateScale = 1.0
): number {
  let bytesPerFrame: number;
  if (colorMode === "rgb") {
    bytesPerFrame =
      sizeMode === "compact"
        ? gridSize === 2
          ? 34_000
          : 13_000
        : gridSize === 2
          ? 56_000
          : 22_000;
  } else {
    bytesPerFrame =
      sizeMode === "compact"
        ? gridSize === 2
          ? 18_000
          : 9_000
        : gridSize === 2
          ? 34_000
          : 16_000;
  }
  const bps = bytesPerFrame * bitrateScale * 8 * fps;
  return Math.max(450_000, Math.min(11_000_000, Math.round(bps)));
}

interface ResolvedCodecConfig {
  config: VideoEncoderConfig;
  muxerCodec: "av1" | "vp9" | "avc";
  label: string;
}

async function pickWebCodecsConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
  codecPreference: CodecPreference
): Promise<ResolvedCodecConfig | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }

  const codecOrder: CodecPreference[] =
    codecPreference === "av1"
      ? ["av1", "vp9", "h264"]
      : codecPreference === "vp9"
        ? ["vp9", "h264"]
        : ["h264"];

  const familySpecs: Record<
    CodecPreference,
    { muxerCodec: "av1" | "vp9" | "avc"; label: string; profiles: string[]; scale: number }
  > = {
    av1: {
      muxerCodec: "av1",
      label: "WebCodecs AV1 MP4",
      profiles: ["av01.0.08M.08", "av01.0.05M.08", "av01.0.04M.08"],
      scale: 0.72,
    },
    vp9: {
      muxerCodec: "vp9",
      label: "WebCodecs VP9 MP4",
      profiles: ["vp09.00.41.08", "vp09.00.31.08", "vp09.00.20.08"],
      scale: 0.85,
    },
    h264: {
      muxerCodec: "avc",
      label: "WebCodecs H.264 MP4",
      profiles: [
        "avc1.64002a",
        "avc1.640032",
        "avc1.640028",
        "avc1.4d002a",
        "avc1.4d0028",
        "avc1.42002a",
        "avc1.420028",
      ],
      scale: 1.0,
    },
  };

  const prefs: HardwareAcceleration[] = ["no-preference", "prefer-software"];

  for (const family of codecOrder) {
    const spec = familySpecs[family];
    const familyBitrate = Math.max(380_000, Math.round(bitrate * spec.scale));
    for (const hardwareAcceleration of prefs) {
      for (const codec of spec.profiles) {
        const cfg: VideoEncoderConfig = {
          codec,
          width,
          height,
          bitrate: familyBitrate,
          bitrateMode: "variable",
          framerate: fps,
          hardwareAcceleration,
        };
        try {
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support.supported) {
            return {
              config: support.config ?? cfg,
              muxerCodec: spec.muxerCodec,
              label: spec.label,
            };
          }
        } catch {
          // Try next profile
        }
      }
    }
  }
  return null;
}

async function renderWithWebCodecs(
  session: EncodedSession,
  stageCanvas: HTMLCanvasElement,
  stageCtx: CanvasRenderingContext2D,
  effectiveGrid: 1 | 2,
  effectiveColor: QrColorMode,
  ecLevel: QrEcLevel,
  squareSize: number,
  footerHeight: number,
  fps: number,
  totalDroplets: number,
  bitrate: number,
  codecPreference: CodecPreference,
  keyFrameInterval: number,
  options: QrVideoOptions
): Promise<{ blob: Blob; totalEncodedFrames: number; engineLabel: string }> {
  const resolved = await pickWebCodecsConfig(
    stageCanvas.width,
    stageCanvas.height,
    fps,
    bitrate,
    codecPreference
  );
  if (!resolved) {
    throw new Error("WebCodecs encoder unavailable.");
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: resolved.muxerCodec,
      width: stageCanvas.width,
      height: stageCanvas.height,
    },
    fastStart: "in-memory",
  });

  let encoderError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure(resolved.config);

  const perFrame = (effectiveGrid === 2 ? 4 : 1) * (effectiveColor === "rgb" ? 3 : 1);
  const totalFrames = Math.ceil(totalDroplets / perFrame);
  const frameDurationUs = Math.round(1_000_000 / fps);
  const safeGop = Math.max(5, keyFrameInterval);
  let frameSeq = 0;

  const getDroplet = (did: number): string | null => {
    if (did >= totalDroplets) return null;
    return session.getDropletPacket(did);
  };

  const pushCurrentCanvasFrame = async () => {
    if (encoderError) throw encoderError;
    if (options.signal?.aborted) throw new Error("Video generation cancelled.");

    const vf = new VideoFrame(stageCanvas, {
      timestamp: frameSeq * frameDurationUs,
      duration: frameDurationUs,
    });
    encoder.encode(vf, { keyFrame: frameSeq % safeGop === 0 });
    vf.close();
    frameSeq += 1;

    while (encoder.encodeQueueSize > 8) {
      if (encoderError) throw encoderError;
      await new Promise((r) => window.setTimeout(r, 4));
    }
  };

  try {
    for (let f = 0; f < totalFrames; f++) {
      if (options.signal?.aborted) throw new Error("Video generation cancelled.");
      const startDid = f * perFrame;
      const endDid = Math.min(startDid + perFrame, totalDroplets);
      const isParity = startDid >= session.blockCount;
      const tag = effectiveColor === "rgb" ? "RGB-3x" : "BW";
      const footerText =
        footerHeight > 0
          ? `FQR3-LT ${effectiveGrid}x${effectiveGrid} ${tag} EC-${ecLevel} | ${
              isParity ? "Parity" : "Data"
            } ${startDid + 1}-${endDid}/${totalDroplets}`
          : undefined;

      drawQrGridFrame(
        stageCtx,
        getDroplet,
        startDid,
        effectiveGrid,
        effectiveColor,
        squareSize,
        footerHeight,
        footerText,
        ecLevel
      );
      await pushCurrentCanvasFrame();
      options.onProgress?.(f + 1, totalFrames);

      if ((f + 1) % 4 === 0) {
        await yieldToUi();
      }
    }

    await pushCurrentCanvasFrame();

    await encoder.flush();
    if (encoderError) throw encoderError;
    encoder.close();
    muxer.finalize();

    return {
      blob: new Blob([target.buffer], { type: "video/mp4" }),
      totalEncodedFrames: frameSeq,
      engineLabel: resolved.label,
    };
  } catch (err) {
    try {
      if (encoder.state !== "closed") encoder.close();
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}

function pickMediaRecorderMime(): { mimeType: string; ext: string } {
  const candidates = [
    { mimeType: "video/mp4;codecs=avc1.42E01E", ext: "mp4" },
    { mimeType: "video/mp4", ext: "mp4" },
    { mimeType: "video/webm;codecs=vp9", ext: "webm" },
    { mimeType: "video/webm;codecs=vp8", ext: "webm" },
    { mimeType: "video/webm", ext: "webm" },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: "video/webm", ext: "webm" };
}

async function renderWithMediaRecorder(
  session: EncodedSession,
  stageCanvas: HTMLCanvasElement,
  stageCtx: CanvasRenderingContext2D,
  effectiveGrid: 1 | 2,
  effectiveColor: QrColorMode,
  ecLevel: QrEcLevel,
  squareSize: number,
  footerHeight: number,
  fps: number,
  totalDroplets: number,
  bitrate: number,
  options: QrVideoOptions
): Promise<{ blob: Blob; mimeType: string; ext: string; totalEncodedFrames: number }> {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("Neither WebCodecs nor MediaRecorder is supported on this device.");
  }

  const { mimeType, ext } = pickMediaRecorderMime();
  const stream = stageCanvas.captureStream(fps);
  const videoTrack = stream.getVideoTracks()[0] as CanvasVideoTrack | undefined;
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: bitrate,
  });

  recorder.ondataavailable = (ev: BlobEvent) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stoppedPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = () => reject(new Error("MediaRecorder failed while encoding video."));
  });

  const perFrame = (effectiveGrid === 2 ? 4 : 1) * (effectiveColor === "rgb" ? 3 : 1);
  const totalFrames = Math.ceil(totalDroplets / perFrame);
  const frameMs = Math.round(1000 / fps);
  const getDroplet = (did: number): string | null =>
    did < totalDroplets ? session.getDropletPacket(did) : null;

  try {
    drawQrGridFrame(
      stageCtx,
      getDroplet,
      0,
      effectiveGrid,
      effectiveColor,
      squareSize,
      footerHeight,
      undefined,
      ecLevel
    );
    recorder.start(250);
    videoTrack?.requestFrame?.();

    for (let f = 0; f < totalFrames; f++) {
      if (options.signal?.aborted) throw new Error("Video generation cancelled.");
      drawQrGridFrame(
        stageCtx,
        getDroplet,
        f * perFrame,
        effectiveGrid,
        effectiveColor,
        squareSize,
        footerHeight,
        undefined,
        ecLevel
      );
      videoTrack?.requestFrame?.();
      options.onProgress?.(f + 1, totalFrames);
      await waitMs(frameMs, options.signal);
    }

    await waitMs(250, options.signal);
  } catch (err) {
    if (recorder.state !== "inactive") recorder.stop();
    stream.getTracks().forEach((t) => t.stop());
    throw err;
  }

  recorder.stop();
  const blob = await stoppedPromise;
  stream.getTracks().forEach((t) => t.stop());
  return { blob, mimeType, ext, totalEncodedFrames: totalFrames };
}

export async function generateQrVideo(
  session: EncodedSession,
  options: QrVideoOptions = {}
): Promise<GeneratedQrVideo> {
  const startedAt = performance.now();
  const fps = Math.max(2, Math.min(24, options.fps ?? 12));
  const redundancyPct = Math.max(0, Math.min(80, options.redundancyPct ?? 15));
  const sizeMode: VideoSizeMode = options.sizeMode ?? "compact";
  const ecLevel: QrEcLevel = options.ecLevel ?? "L";
  const codecPreference: CodecPreference = options.codecPreference ?? "h264";
  const keyFrameInterval = options.keyFrameInterval ?? 20;
  const bitrateScale = options.bitrateScale ?? 1.0;

  const requestedColor: QrColorMode = options.colorMode ?? "rgb";
  const effectiveColor: QrColorMode = session.blockCount <= 1 ? "bw" : requestedColor;
  const requestedGrid: 1 | 2 = options.gridSize ?? 2;
  const singleFrameCapacity = effectiveColor === "rgb" ? 3 : 1;
  const effectiveGrid: 1 | 2 =
    session.blockCount <= singleFrameCapacity ? 1 : requestedGrid;

  const extraParity =
    session.blockCount <= 1
      ? 0
      : Math.ceil((session.blockCount * redundancyPct) / 100);
  const totalDroplets = session.blockCount + extraParity;
  const dropletsPerFrame =
    (effectiveGrid === 2 ? 4 : 1) * (effectiveColor === "rgb" ? 3 : 1);

  const { squareSize, footerHeight } = computeTargetDimensions(
    session,
    effectiveGrid,
    effectiveColor,
    sizeMode,
    ecLevel,
    options.pxPerMod
  );
  const bitrate = computeTargetBitrate(
    fps,
    effectiveGrid,
    effectiveColor,
    sizeMode,
    bitrateScale
  );

  const stageCanvas = document.createElement("canvas");
  stageCanvas.width = squareSize;
  stageCanvas.height = squareSize + footerHeight;
  const stageCtx = stageCanvas.getContext("2d");
  if (!stageCtx) throw new Error("Could not initialize 2D canvas context.");

  const baseName = session.fileName.replace(/\.[^.]+$/, "");
  const resolution = `${stageCanvas.width}x${stageCanvas.height}`;

  try {
    const res = await renderWithWebCodecs(
      session,
      stageCanvas,
      stageCtx,
      effectiveGrid,
      effectiveColor,
      ecLevel,
      squareSize,
      footerHeight,
      fps,
      totalDroplets,
      bitrate,
      codecPreference,
      keyFrameInterval,
      options
    );
    return {
      blob: res.blob,
      url: URL.createObjectURL(res.blob),
      fileName: `${baseName}_FileQR.mp4`,
      mimeType: "video/mp4",
      durationSec: res.totalEncodedFrames / fps,
      renderTimeSec: (performance.now() - startedAt) / 1000,
      engine: res.engineLabel,
      gridSize: effectiveGrid,
      colorMode: effectiveColor,
      dropletsPerFrame,
      videoFrames: res.totalEncodedFrames,
      resolution,
    };
  } catch (err) {
    if (options.signal?.aborted) throw err;
    const res = await renderWithMediaRecorder(
      session,
      stageCanvas,
      stageCtx,
      effectiveGrid,
      effectiveColor,
      ecLevel,
      squareSize,
      footerHeight,
      fps,
      totalDroplets,
      bitrate,
      options
    );
    return {
      blob: res.blob,
      url: URL.createObjectURL(res.blob),
      fileName: `${baseName}_FileQR.${res.ext}`,
      mimeType: res.mimeType,
      durationSec: res.totalEncodedFrames / fps + 0.25,
      renderTimeSec: (performance.now() - startedAt) / 1000,
      engine: "MediaRecorder (Fallback)",
      gridSize: effectiveGrid,
      colorMode: effectiveColor,
      dropletsPerFrame,
      videoFrames: res.totalEncodedFrames,
      resolution,
    };
  }
}