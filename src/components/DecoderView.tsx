import React, { useEffect, useRef, useState } from "react";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import {
  Camera,
  Monitor,
  Image as ImageIcon,
  FileText,
  Film,
  Download,
  RotateCcw,
  StopCircle,
  XCircle,
  Lock,
  Unlock,
  Eye,
  EyeOff,
} from "lucide-react";
import { PacketReassembler } from "../core/packetEngine";
import { decodeAllQrsFromCanvas } from "../core/qrDecoder";
import { decodeQrFromVideoFile } from "../core/qrVideoDecoder";
import { extractEnvelopeFromPdf, unlockPdfVault } from "../core/pdfVault";
import { saveReconstructedFile } from "../core/fileSaver";
import { ScreenQr } from "../plugins/screenQr";
import { ReceiveProgress } from "../types/protocol";

type ScanMode = "idle" | "camera" | "screen" | "android-screen" | "video-file";

export const DecoderView: React.FC = () => {
  const [mode, setMode] = useState<ScanMode>("idle");
  const [progress, setProgress] = useState<ReceiveProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [videoScanProgress, setVideoScanProgress] = useState({ pct: 0, text: "" });

  // Password word for unlocking FQR4 transfers (PDF Vault or QR Video)
  const [decodePassword, setDecodePassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);

  const passwordRef = useRef<string>("");
  const pdfEnvelopeRef = useRef<Uint8Array | null>(null);
  const pdfUrlRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const videoAbortRef = useRef<AbortController | null>(null);
  const nativeHandlesRef = useRef<PluginListenerHandle[]>([]);
  const reassemblerRef = useRef<PacketReassembler>(new PacketReassembler());

  useEffect(() => {
    passwordRef.current = decodePassword;
  }, [decodePassword]);

  const clearPdfState = () => {
    pdfEnvelopeRef.current = null;
    if (pdfUrlRef.current) {
      URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = null;
    }
  };

  const clearNativeListeners = async () => {
    for (const handle of nativeHandlesRef.current) {
      await handle.remove();
    }
    nativeHandlesRef.current = [];
  };

  const stopStream = async () => {
    if (videoAbortRef.current) {
      videoAbortRef.current.abort();
      videoAbortRef.current = null;
    }
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    inFlightRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (Capacitor.getPlatform() === "android") {
      await clearNativeListeners();
      ScreenQr.stopScreenScan().catch(() => {});
    }
    setMode("idle");
  };

  useEffect(() => {
    return () => {
      void stopStream();
      clearPdfState();
    };
  }, []);

  const attemptUnlock = async (word: string, silentIfEmpty = false): Promise<boolean> => {
    const trimmed = word.trim();
    if (!trimmed) {
      if (!silentIfEmpty) {
        setErrorMsg("Enter the secret password word used to lock this transfer.");
      }
      return false;
    }

    setIsUnlocking(true);
    setErrorMsg(null);
    try {
      // Path 1: Unlocking a loaded 1.00x Locked PDF Vault
      if (pdfEnvelopeRef.current) {
        const result = await unlockPdfVault(pdfEnvelopeRef.current, trimmed);
        clearPdfState();
        pdfUrlRef.current = result.url;
        setProgress({
          sessionId: "PDF",
          fileName: result.fileName,
          mimeType: result.mimeType,
          totalChunks: 1,
          receivedCount: 1,
          missingIndices: [],
          isComplete: true,
          checksumValid: result.checksumValid,
          requiresPassword: true,
          isLocked: false,
          protocol: "FQR4-LOCKED",
          reconstructedFile: {
            blob: result.blob,
            url: result.url,
            fileName: result.fileName,
            size: result.size,
          },
        });
        setSaveStatus(`Unlocked ${result.fileName} from Locked PDF!`);
        return true;
      }

      // Path 2: Unlocking an FQR4 QR Video / Screen / Camera scan
      const unlocked = await reassemblerRef.current.unlockWithPassword(trimmed);
      if (unlocked) {
        setProgress({ ...unlocked });
        if (!unlocked.isLocked && unlocked.reconstructedFile) {
          setSaveStatus(`Unlocked ${unlocked.reconstructedFile.fileName}!`);
          return true;
        }
      }
      return false;
    } catch (err) {
      setErrorMsg((err as Error).message);
      return false;
    } finally {
      setIsUnlocking(false);
    }
  };

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    await stopStream();
    reassemblerRef.current.reset();
    clearPdfState();
    setErrorMsg(null);
    setSaveStatus(null);

    try {
      const envelope = await extractEnvelopeFromPdf(file);
      pdfEnvelopeRef.current = envelope;

      setProgress({
        sessionId: "PDF",
        fileName: `${file.name} — Password Required`,
        mimeType: "application/octet-stream",
        totalChunks: 1,
        receivedCount: 1,
        missingIndices: [],
        isComplete: true,
        checksumValid: null,
        requiresPassword: true,
        isLocked: true,
        protocol: "FQR4-LOCKED",
      });

      if (passwordRef.current.trim()) {
        await attemptUnlock(passwordRef.current, true);
      } else {
        setSaveStatus(
          "Locked PDF loaded! Enter the secret password word above and click Unlock."
        );
      }
    } catch (err) {
      setProgress(null);
      setErrorMsg((err as Error).message);
    }
  };

  const handleDecodedPayloads = (rawValues: string[]): boolean => {
    clearPdfState();
    let latest: ReceiveProgress | null = null;
    for (const rawValue of rawValues) {
      const next = reassemblerRef.current.ingestPacket(rawValue);
      if (next) latest = next;
    }
    if (latest) {
      setProgress({ ...latest });
      if (latest.isComplete) {
        if (latest.isLocked) {
          if (passwordRef.current.trim()) {
            void attemptUnlock(passwordRef.current, true);
          } else {
            setSaveStatus(
              "All blocks captured! Enter the secret password word above to unlock the file."
            );
          }
        }
        return true;
      }
    }
    return false;
  };

  const beginScanningLoop = async (stream: MediaStream, targetMode: ScanMode) => {
    await stopStream();
    clearPdfState();
    setErrorMsg(null);
    streamRef.current = stream;
    setMode(targetMode);

    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      void stopStream();
    });

    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    await video.play();

    timerRef.current = window.setInterval(async () => {
      if (inFlightRef.current) return;
      const v = videoRef.current;
      const c = canvasRef.current;
      if (!v || !c || v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      if (!v.videoWidth || !v.videoHeight) return;

      inFlightRef.current = true;
      try {
        const scale = Math.min(1, 1440 / v.videoWidth);
        const w = Math.round(v.videoWidth * scale);
        const h = Math.round(v.videoHeight * scale);
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }

        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;

        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(v, 0, 0, w, h);
        const rawValues = await decodeAllQrsFromCanvas(c, ctx, targetMode === "screen");
        if (rawValues.length > 0 && handleDecodedPayloads(rawValues)) {
          void stopStream();
        }
      } finally {
        inFlightRef.current = false;
      }
    }, 50);
  };

  const startCameraScan = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 } },
        audio: false,
      });
      await beginScanningLoop(stream, "camera");
    } catch (err) {
      setErrorMsg(`Camera unavailable: ${(err as Error).message}`);
    }
  };

  const startScreenScan = async () => {
    setErrorMsg(null);
    clearPdfState();

    if (Capacitor.getPlatform() === "android") {
      try {
        await stopStream();
        const frameHandle = await ScreenQr.addListener("qrFrame", ({ rawValue }) => {
          if (handleDecodedPayloads([rawValue])) {
            void stopStream();
          }
        });
        const stopHandle = await ScreenQr.addListener("scanStopped", () => {
          setMode("idle");
        });
        nativeHandlesRef.current = [frameHandle, stopHandle];

        await ScreenQr.startScreenScan();
        setMode("android-screen");
      } catch (err) {
        await clearNativeListeners();
        setErrorMsg(`Android screen scan failed: ${(err as Error).message}`);
      }
      return;
    }

    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error(
          "Screen capture is not supported in this browser. Use Open Locked PDF or Scan Video File."
        );
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 20, max: 30 } },
        audio: false,
      });
      await beginScanningLoop(stream, "screen");
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    await stopStream();
    clearPdfState();
    setErrorMsg(null);
    setSaveStatus(null);
    setMode("video-file");
    setVideoScanProgress({ pct: 0, text: `Opening ${file.name}...` });

    const controller = new AbortController();
    videoAbortRef.current = controller;

    try {
      const result = await decodeQrFromVideoFile(file, {
        stepSec: 0.048,
        signal: controller.signal,
        onPackets: (rawValues) => handleDecodedPayloads(rawValues),
        onProgress: (pct, text) => setVideoScanProgress({ pct, text }),
      });

      if (result.completed) {
        const current = reassemblerRef.current.getProgress();
        if (current?.isLocked) {
          if (passwordRef.current.trim()) {
            const ok = await attemptUnlock(passwordRef.current, true);
            if (ok) {
              setSaveStatus(`Solved & unlocked in ${result.elapsedSec.toFixed(1)}s!`);
            }
          } else {
            setSaveStatus(
              `Solved 100% of blocks in ${result.elapsedSec.toFixed(
                1
              )}s! Enter the password word to unlock.`
            );
          }
        } else {
          setSaveStatus(`Solved 100% of blocks in ${result.elapsedSec.toFixed(1)}s!`);
        }
      } else {
        const current = reassemblerRef.current.getProgress();
        if (current) {
          setErrorMsg(
            `Scanned entire video (${result.elapsedSec.toFixed(1)}s): solved ${
              current.receivedCount
            }/${current.totalChunks} blocks (${
              current.pendingDroplets ?? 0
            } LT parity pending). Try slightly higher LT Parity % or High Quality mode.`
          );
        } else {
          setErrorMsg("No valid FileQR codes were detected in that video.");
        }
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      videoAbortRef.current = null;
      setMode("idle");
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    clearPdfState();
    setErrorMsg(null);

    const img = new Image();
    img.onload = async () => {
      const c = canvasRef.current;
      if (!c) return;
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(img, 0, 0);
      const rawValues = await decodeAllQrsFromCanvas(c, ctx, true);
      if (rawValues.length > 0) {
        handleDecodedPayloads(rawValues);
      } else {
        setErrorMsg("No valid FileQR code detected in that image.");
      }
    };
    img.src = URL.createObjectURL(file);
  };

  const handleSaveFile = async () => {
    if (!progress?.reconstructedFile) return;
    setSaveStatus(null);
    setErrorMsg(null);
    try {
      const msg = await saveReconstructedFile(
        progress.reconstructedFile.blob,
        progress.reconstructedFile.fileName,
        progress.mimeType
      );
      setSaveStatus(msg);
    } catch (err) {
      setErrorMsg(`Could not save file: ${(err as Error).message}`);
    }
  };

  const handleReset = () => {
    void stopStream();
    clearPdfState();
    reassemblerRef.current.reset();
    setProgress(null);
    setErrorMsg(null);
    setSaveStatus(null);
  };

  const pct = progress
    ? Math.round((progress.receivedCount / progress.totalChunks) * 100)
    : 0;

  return (
    <div className="panel">
      {/* PASSWORD WORD ENTRY (ENTER BEFORE OR AFTER LOADING/SCANNING) */}
      <div className="progress-card">
        <div className="meta-row">
          <strong>
            <Lock size={15} /> Secret Password Word
          </strong>
          <span style={{ fontSize: "0.8rem", opacity: 0.85 }}>
            Enter before opening PDF/video for instant auto-unlock, or after loading
          </span>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <input
            type={showPassword ? "text" : "password"}
            className="text-input"
            placeholder="Enter the exact password word from the sender..."
            value={decodePassword}
            onChange={(e) => setDecodePassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && progress?.isLocked) {
                void attemptUnlock(decodePassword);
              }
            }}
            autoComplete="off"
          />
          <button
            type="button"
            className="btn"
            onClick={() => setShowPassword((v) => !v)}
            title={showPassword ? "Hide word" : "Show word"}
          >
            {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
          {progress?.isLocked && (
            <button
              type="button"
              className="btn success"
              disabled={isUnlocking || !decodePassword.trim()}
              onClick={() => void attemptUnlock(decodePassword)}
            >
              <Unlock size={16} /> {isUnlocking ? "Unlocking..." : "Unlock"}
            </button>
          )}
        </div>
      </div>

      {/* DECODE SOURCES */}
      <div className="controls">
        <label className="btn success">
          <FileText size={16} /> Open Locked PDF
          <input type="file" accept="application/pdf,.pdf" onChange={handlePdfUpload} hidden />
        </label>
        <label className="btn primary">
          <Film size={16} /> Scan Video File
          <input type="file" accept="video/*" onChange={handleVideoUpload} hidden />
        </label>
        <button className="btn" onClick={startScreenScan} disabled={mode === "video-file"}>
          <Monitor size={16} /> Scan Screen / Window
        </button>
        <button className="btn" onClick={startCameraScan} disabled={mode === "video-file"}>
          <Camera size={16} /> Scan Camera
        </button>
        <label className="btn">
          <ImageIcon size={16} /> Scan Image
          <input type="file" accept="image/*" onChange={handleImageUpload} hidden />
        </label>
        {mode !== "idle" && (
          <button className="btn danger" onClick={() => void stopStream()}>
            {mode === "video-file" ? <XCircle size={16} /> : <StopCircle size={16} />}
            {mode === "video-file" ? "Cancel Video Scan" : "Stop"}
          </button>
        )}
      </div>

      {mode === "android-screen" && (
        <div className="warning-banner">
          Android RGB 3x + B&amp;W LT screen scanner active (1080p / 60ms). Play any FileQR video in
          another app or split-screen—LT parity recovers dropped frames automatically.
        </div>
      )}

      {mode === "video-file" && (
        <div className="progress-card">
          <div className="meta-row">
            <strong>{videoScanProgress.text}</strong>
            <span>{videoScanProgress.pct}%</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${videoScanProgress.pct}%` }} />
          </div>
        </div>
      )}

      {errorMsg && <div className="warning-banner">{errorMsg}</div>}
      {saveStatus && <div className="meta-row"><strong>{saveStatus}</strong></div>}

      <div
        className={`preview-box ${
          mode === "idle" || mode === "android-screen" || mode === "video-file" ? "hidden" : ""
        }`}
      >
        <video ref={videoRef} playsInline muted />
      </div>
      <canvas ref={canvasRef} hidden />

      {progress && (
        <div className="progress-card">
          <div className="meta-row">
            <strong>{progress.fileName}</strong>
            <span>
              {progress.sessionId === "PDF"
                ? progress.isLocked
                  ? "Locked PDF Vault Ready"
                  : "Unlocked PDF Vault (100%)"
                : `${progress.receivedCount} / ${progress.totalChunks} blocks (${pct}%)`}
              {progress.sessionId !== "PDF" &&
              (progress.protocol === "FQR4-LOCKED" || progress.protocol === "FQR3-LT") &&
              !progress.isComplete
                ? ` | LT Buffer: ${progress.pendingDroplets ?? 0}`
                : ""}
            </span>
          </div>

          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>

          {progress.isLocked && (
            <div className="download-box">
              <span>
                <Lock size={15} /> Encrypted payload ready. Enter the matching password word above
                and click <strong>Unlock</strong>.
              </span>
              <button
                className="btn success"
                disabled={isUnlocking || !decodePassword.trim()}
                onClick={() => void attemptUnlock(decodePassword)}
              >
                <Unlock size={16} /> {isUnlocking ? "Decrypting..." : "Unlock & Decrypt"}
              </button>
            </div>
          )}

          {progress.reconstructedFile && !progress.isLocked && (
            <div className="download-box">
              <span>
                CRC32 Check:{" "}
                <strong>{progress.checksumValid ? "VERIFIED" : "MISMATCH"}</strong> (
                {(progress.reconstructedFile.size / 1024).toFixed(1)} KB)
              </span>
              <button className="btn success" onClick={handleSaveFile}>
                <Download size={16} /> Save {progress.reconstructedFile.fileName}
              </button>
            </div>
          )}

          <button className="btn" onClick={handleReset}>
            <RotateCcw size={16} /> Clear Buffer
          </button>
        </div>
      )}
    </div>
  );
};