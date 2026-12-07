import { decodeAllQrsFromCanvas } from "./qrDecoder";

export interface VideoDecodeOptions {
  stepSec?: number;
  onPackets: (rawValues: string[]) => boolean;
  onProgress?: (pct: number, statusText: string) => void;
  signal?: AbortSignal;
}

export interface VideoDecodeResult {
  framesChecked: number;
  qrHits: number;
  completed: boolean;
  elapsedSec: number;
}

function waitForMetadata(video: HTMLVideoElement, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      resolve();
      return;
    }
    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onLoad);
      video.removeEventListener("error", onErr);
      signal?.removeEventListener("abort", onAbort);
    };
    const onLoad = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error("Could not read this video file format."));
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("Video scan cancelled."));
    };
    video.addEventListener("loadedmetadata", onLoad, { once: true });
    video.addEventListener("error", onErr, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function resolveDuration(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) {
    return Promise.resolve(video.duration);
  }

  return new Promise((resolve) => {
    const finish = (dur: number) => {
      window.clearTimeout(timer);
      video.removeEventListener("timeupdate", onCheck);
      video.removeEventListener("durationchange", onCheck);
      resolve(dur);
    };
    const onCheck = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish(video.duration);
      }
    };
    const timer = window.setTimeout(() => {
      finish(Number.isFinite(video.duration) ? video.duration : NaN);
    }, 1200);

    video.addEventListener("timeupdate", onCheck);
    video.addEventListener("durationchange", onCheck);
    try {
      video.currentTime = 1e7;
    } catch {
      finish(NaN);
    }
  });
}

function seekVideo(
  video: HTMLVideoElement,
  targetSec: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Video scan cancelled."));
      return;
    }
    if (
      Math.abs(video.currentTime - targetSec) < 0.004 &&
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      resolve();
      return;
    }

    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      signal?.removeEventListener("abort", onAbort);
    };
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("Video scan cancelled."));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, 700);

    video.addEventListener("seeked", onSeeked, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    video.currentTime = targetSec;
  });
}

export async function decodeQrFromVideoFile(
  file: File,
  options: VideoDecodeOptions
): Promise<VideoDecodeResult> {
  const startedAt = performance.now();
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = objectUrl;

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    URL.revokeObjectURL(objectUrl);
    throw new Error("Could not initialize 2D canvas context.");
  }

  let framesChecked = 0;
  let qrHits = 0;
  let completed = false;

  const sampleCurrentFrame = async (): Promise<boolean> => {
    if (!video.videoWidth || !video.videoHeight) return false;
    // Keep 1:1 native pixels up to 1440px so compact 3px/module QR videos stay razor sharp
    const scale = Math.min(1, 1440 / video.videoWidth);
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(video, 0, 0, w, h);

    framesChecked += 1;
    const values = await decodeAllQrsFromCanvas(canvas, ctx, true);
    if (values.length > 0) {
      qrHits += values.length;
      return options.onPackets(values);
    }
    return false;
  };

  try {
    await waitForMetadata(video, options.signal);
    const duration = await resolveDuration(video);
    const stepSec = options.stepSec ?? 0.048;

    if (Number.isFinite(duration) && duration > 0) {
      const scanPass = async (offset: number, passLabel: string) => {
        for (let t = offset; t <= duration; t += stepSec) {
          if (options.signal?.aborted) {
            throw new Error("Video scan cancelled.");
          }
          await seekVideo(video, Math.min(t, duration), options.signal);
          const pct = Math.min(99, Math.round((t / duration) * 100));
          options.onProgress?.(
            pct,
            `${passLabel} ${t.toFixed(1)}s / ${duration.toFixed(1)}s`
          );

          if (await sampleCurrentFrame()) {
            completed = true;
            options.onProgress?.(100, "100% solved via LT Fountain Decoder!");
            return;
          }
        }
      };

      await scanPass(0, "Decoding video");
      // Automatic half-step recovery pass only if any frames landed between seek points
      if (!completed) {
        await scanPass(stepSec / 2, "Recovery pass");
      }
    } else {
      video.currentTime = 0;
      video.playbackRate = 1.5;
      await video.play();

      await new Promise<void>((resolve, reject) => {
        let busy = false;
        const finish = (err?: Error) => {
          window.clearInterval(timer);
          video.pause();
          video.removeEventListener("ended", onEnded);
          options.signal?.removeEventListener("abort", onAbort);
          if (err) reject(err);
          else resolve();
        };

        const onEnded = () => finish();
        const onAbort = () => finish(new Error("Video scan cancelled."));
        video.addEventListener("ended", onEnded, { once: true });
        options.signal?.addEventListener("abort", onAbort, { once: true });

        const timer = window.setInterval(async () => {
          if (busy || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
          busy = true;
          try {
            options.onProgress?.(50, `Decoding video (${video.currentTime.toFixed(1)}s)...`);
            if (await sampleCurrentFrame()) {
              completed = true;
              options.onProgress?.(100, "100% solved via LT Fountain Decoder!");
              finish();
            }
          } finally {
            busy = false;
          }
        }, 45);
      });
    }
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }

  return {
    framesChecked,
    qrHits,
    completed,
    elapsedSec: (performance.now() - startedAt) / 1000,
  };
}