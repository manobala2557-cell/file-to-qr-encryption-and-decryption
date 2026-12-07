import React, { useEffect, useRef, useState } from "react";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { Camera, Monitor, Image as ImageIcon, Download, RotateCcw, StopCircle } from "lucide-react";
import { PacketReassembler } from "../core/packetEngine";
import { decodeQrFromCanvas } from "../core/qrDecoder";
import { saveReconstructedFile } from "../core/fileSaver";
import { ScreenQr } from "../plugins/screenQr";
import { ReceiveProgress } from "../types/protocol";

type ScanMode = "idle" | "camera" | "screen" | "android-screen";

export const DecoderView: React.FC = () => {
  const [mode, setMode] = useState<ScanMode>("idle");
  const [progress, setProgress] = useState<ReceiveProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const nativeHandlesRef = useRef<PluginListenerHandle[]>([]);
  const reassemblerRef = useRef<PacketReassembler>(new PacketReassembler());

  const clearNativeListeners = async () => {
    for (const handle of nativeHandlesRef.current) {
      await handle.remove();
    }
    nativeHandlesRef.current = [];
  };

  const stopStream = async () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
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
    };
  }, []);

  const handleDecodedPayload = (rawValue: string) => {
    const nextProgress = reassemblerRef.current.ingestPacket(rawValue);
    if (nextProgress) {
      setProgress({ ...nextProgress });
      if (nextProgress.isComplete) {
        void stopStream();
      }
    }
  };

  const beginScanningLoop = async (stream: MediaStream, targetMode: ScanMode) => {
    await stopStream();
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
      const v = videoRef.current;
      const c = canvasRef.current;
      if (!v || !c || v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      if (!v.videoWidth || !v.videoHeight) return;

      const scale = Math.min(1, 1280 / v.videoWidth);
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);

      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(v, 0, 0, c.width, c.height);
      const rawValue = await decodeQrFromCanvas(c, ctx);
      if (rawValue) {
        handleDecodedPayload(rawValue);
      }
    }, 90);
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

    // Native Android MediaProjection + ML Kit path
    if (Capacitor.getPlatform() === "android") {
      try {
        await stopStream();
        const frameHandle = await ScreenQr.addListener("qrFrame", ({ rawValue }) => {
          handleDecodedPayload(rawValue);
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

    // Web & Electron Desktop path
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error(
          "Screen capture is not supported in this browser. Use the native Android app or Scan Screenshot."
        );
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      await beginScanningLoop(stream, "screen");
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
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
      const raw = await decodeQrFromCanvas(c, ctx);
      if (raw) {
        handleDecodedPayload(raw);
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
      <div className="controls">
        <button className="btn primary" onClick={startCameraScan}>
          <Camera size={16} /> Scan with Camera
        </button>
        <button className="btn primary" onClick={startScreenScan}>
          <Monitor size={16} /> Scan Screen / Window
        </button>
        <label className="btn">
          <ImageIcon size={16} /> Scan Screenshot / Image
          <input type="file" accept="image/*" onChange={handleImageUpload} hidden />
        </label>
        {mode !== "idle" && (
          <button className="btn danger" onClick={() => void stopStream()}>
            <StopCircle size={16} /> Stop
          </button>
        )}
      </div>

      {mode === "android-screen" && (
        <div className="warning-banner">
          Android screen scanner is active in the background. Switch to any app or split-screen
          showing a FileQR code, then return here to save your file.
        </div>
      )}

      {errorMsg && <div className="warning-banner">{errorMsg}</div>}
      {saveStatus && <div className="meta-row"><strong>{saveStatus}</strong></div>}

      <div className={`preview-box ${mode === "idle" || mode === "android-screen" ? "hidden" : ""}`}>
        <video ref={videoRef} playsInline muted />
      </div>
      <canvas ref={canvasRef} hidden />

      {progress && (
        <div className="progress-card">
          <div className="meta-row">
            <strong>{progress.fileName}</strong>
            <span>
              {progress.receivedCount} / {progress.totalChunks} chunks ({pct}%)
            </span>
          </div>

          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>

          {progress.reconstructedFile && (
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