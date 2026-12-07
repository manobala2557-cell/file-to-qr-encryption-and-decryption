import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Upload,
  Play,
  Pause,
  AlertTriangle,
  FileCheck,
  FileText,
  Film,
  Download,
  XCircle,
  Grid2x2,
  Square,
  Minimize2,
  Sparkles,
  Palette,
  Contrast,
  Monitor,
  Camera,
  Sliders,
  Check,
  Lock,
  Eye,
  EyeOff,
} from "lucide-react";
import { createFountainSession } from "../core/fountainEngine";
import {
  DetectedFileProfile,
  detectFileProfile,
  EncodingPreset,
  getAllPresets,
  resolveEncodingPreset,
} from "../core/encodingPresets";
import {
  createLockedPdfVault,
  estimateLockedPdfBytes,
  GeneratedPdfVault,
} from "../core/pdfVault";
import { drawQrGridFrame } from "../core/qrRenderer";
import { generateQrVideo, GeneratedQrVideo } from "../core/qrVideoGenerator";
import { saveReconstructedFile } from "../core/fileSaver";
import {
  CodecPreference,
  CompressionPolicy,
  EncodedSession,
  EncodingPriority,
  QrColorMode,
  QrEcLevel,
  TransferMethod,
  VideoSizeMode,
} from "../types/protocol";

type OutputFormat = "pdf" | "video";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

export const EncoderView: React.FC = () => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileProfile, setFileProfile] = useState<DetectedFileProfile | null>(null);

  // Output format: 1.00x Locked PDF (default) vs QR Video / Live Stream
  const [outputFormat, setOutputFormat] = useState<OutputFormat>("pdf");

  // Secret password word (required for AES-256 FQR4 locking)
  const [password, setPassword] = useState("");
  const [debouncedPassword, setDebouncedPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Locked PDF state
  const [pdfCompression, setPdfCompression] = useState<CompressionPolicy>("auto");
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [generatedPdf, setGeneratedPdf] = useState<GeneratedPdfVault | null>(null);
  const [pdfStatus, setPdfStatus] = useState<string | null>(null);

  // Guided encoding questions (for QR Video mode)
  const [transferMethod, setTransferMethod] = useState<TransferMethod>("video-file");
  const [priority, setPriority] = useState<EncodingPriority>("smallest");
  const [showAllPresets, setShowAllPresets] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Active QR Video preset parameters
  const [activePreset, setActivePreset] = useState<EncodingPreset>(() =>
    resolveEncodingPreset("binary-app", "video-file", "smallest")
  );
  const [isCustomOverride, setIsCustomOverride] = useState(false);

  const [compression, setCompression] = useState<CompressionPolicy>(activePreset.compression);
  const [colorMode, setColorMode] = useState<QrColorMode>(activePreset.colorMode);
  const [gridSize, setGridSize] = useState<1 | 2>(activePreset.gridSize);
  const [sizeMode, setSizeMode] = useState<VideoSizeMode>(activePreset.sizeMode);
  const [ecLevel, setEcLevel] = useState<QrEcLevel>(activePreset.ecLevel);
  const [codecPreference, setCodecPreference] = useState<CodecPreference>(
    activePreset.codecPreference
  );
  const [fps, setFps] = useState(activePreset.fps);
  const [redundancyPct, setRedundancyPct] = useState(activePreset.redundancyPct);
  const [chunkSize, setChunkSize] = useState(activePreset.chunkSize);
  const [keyFrameInterval, setKeyFrameInterval] = useState(activePreset.keyFrameInterval);
  const [pxPerMod, setPxPerMod] = useState(activePreset.pxPerMod);
  const [bitrateScale, setBitrateScale] = useState(activePreset.bitrateScale);

  const [session, setSession] = useState<EncodedSession | null>(null);
  const [isPreparing, setIsPreparing] = useState(false);
  const [dropletCursor, setDropletCursor] = useState(0);
  const [playing, setPlaying] = useState(true);

  const [isRecording, setIsRecording] = useState(false);
  const [recordProgress, setRecordProgress] = useState({ current: 0, total: 0 });
  const [generatedVideo, setGeneratedVideo] = useState<GeneratedQrVideo | null>(null);
  const [videoStatus, setVideoStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const allPresets = useMemo(() => getAllPresets(), []);
  const trimmedPassword = password.trim();
  const isPasswordSyncing = trimmedPassword !== debouncedPassword;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedPassword(password.trim());
    }, 350);
    return () => window.clearTimeout(timer);
  }, [password]);

  const applyPreset = (preset: EncodingPreset) => {
    setActivePreset(preset);
    setIsCustomOverride(false);
    setCompression(preset.compression);
    setColorMode(preset.colorMode);
    setGridSize(preset.gridSize);
    setSizeMode(preset.sizeMode);
    setEcLevel(preset.ecLevel);
    setCodecPreference(preset.codecPreference);
    setFps(preset.fps);
    setRedundancyPct(preset.redundancyPct);
    setChunkSize(preset.chunkSize);
    setKeyFrameInterval(preset.keyFrameInterval);
    setPxPerMod(preset.pxPerMod);
    setBitrateScale(preset.bitrateScale);
  };

  useEffect(() => {
    const category = fileProfile?.category ?? "binary-app";
    const resolved = resolveEncodingPreset(category, transferMethod, priority);
    applyPreset(resolved);

    if (category === "compressible") setPdfCompression("max");
    else if (category === "compressed-media") setPdfCompression("none");
    else setPdfCompression("auto");
  }, [fileProfile?.category, transferMethod, priority]);

  const effectiveColor: QrColorMode =
    session && session.blockCount <= 1 ? "bw" : colorMode;
  const singleFrameCapacity = effectiveColor === "rgb" ? 3 : 1;
  const effectiveGrid: 1 | 2 =
    session && session.blockCount <= singleFrameCapacity ? 1 : gridSize;
  const perFrame =
    (effectiveGrid === 2 ? 4 : 1) * (effectiveColor === "rgb" ? 3 : 1);

  const videoDroplets = session
    ? session.blockCount +
      (session.blockCount <= 1 ? 0 : Math.ceil((session.blockCount * redundancyPct) / 100))
    : 0;
  const totalVideoFrames = session ? Math.ceil(videoDroplets / perFrame) : 0;

  const clearGeneratedVideo = () => {
    setGeneratedVideo((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
    setVideoStatus(null);
  };

  const clearGeneratedPdf = () => {
    setGeneratedPdf((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
    setPdfStatus(null);
  };

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearGeneratedVideo();
      clearGeneratedPdf();
    };
  }, []);

  // Only build QR fountain session when in QR Video mode (saves RAM & CPU in PDF mode)
  useEffect(() => {
    if (outputFormat !== "video" || !selectedFile || !debouncedPassword) {
      setSession(null);
      clearGeneratedVideo();
      return;
    }

    let cancelled = false;
    abortRef.current?.abort();
    clearGeneratedVideo();
    setErrorMsg(null);
    setIsPreparing(true);

    createFountainSession(selectedFile, chunkSize, compression, debouncedPassword)
      .then((res) => {
        if (!cancelled) {
          setSession(res);
          setDropletCursor(0);
          setPlaying(true);
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(`Failed to lock file: ${(err as Error).message}`);
      })
      .finally(() => {
        if (!cancelled) setIsPreparing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [outputFormat, selectedFile, chunkSize, compression, debouncedPassword]);

  // Clear previously generated PDF when file, password, or compression changes
  useEffect(() => {
    clearGeneratedPdf();
  }, [selectedFile, password, pdfCompression]);

  useEffect(() => {
    setDropletCursor(0);
  }, [gridSize, colorMode, ecLevel]);

  useEffect(() => {
    if (
      outputFormat !== "video" ||
      !session ||
      session.blockCount <= perFrame ||
      !playing ||
      isRecording
    ) {
      return;
    }
    const maxLiveCycle = Math.max(session.blockCount * 4, session.blockCount + 400);
    const interval = window.setInterval(() => {
      setDropletCursor((prev) => {
        const next = prev + perFrame;
        return next >= maxLiveCycle ? 0 : next;
      });
    }, Math.round(1000 / fps));
    return () => window.clearInterval(interval);
  }, [outputFormat, session, perFrame, playing, fps, isRecording]);

  useEffect(() => {
    if (outputFormat !== "video" || !session || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const size = effectiveGrid === 2 ? 560 : 384;
    if (canvas.width !== size || canvas.height !== size) {
      canvas.width = size;
      canvas.height = size;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    drawQrGridFrame(
      ctx,
      (did) => session.getDropletPacket(did),
      dropletCursor,
      effectiveGrid,
      effectiveColor,
      size,
      0,
      undefined,
      ecLevel
    );
  }, [outputFormat, session, dropletCursor, effectiveGrid, effectiveColor, ecLevel]);

  // Live size & duration estimates before clicking Generate
  const pdfEstimate = useMemo(() => {
    if (!selectedFile) return null;
    return estimateLockedPdfBytes(selectedFile, pdfCompression);
  }, [selectedFile, pdfCompression]);

  const videoEstimate = useMemo(() => {
    if (!session || totalVideoFrames <= 0) return null;
    const bytesPerFrame =
      effectiveColor === "rgb"
        ? sizeMode === "compact"
          ? effectiveGrid === 2
            ? 34_000
            : 13_000
          : effectiveGrid === 2
            ? 56_000
            : 22_000
        : sizeMode === "compact"
          ? effectiveGrid === 2
            ? 18_000
            : 9_000
          : effectiveGrid === 2
            ? 34_000
            : 16_000;

    const codecScale =
      codecPreference === "av1" ? 0.72 : codecPreference === "vp9" ? 0.85 : 1.0;
    const rawBps = Math.max(
      450_000,
      Math.min(11_000_000, Math.round(bytesPerFrame * bitrateScale * 8 * fps))
    );
    const effectiveBps = Math.max(380_000, Math.round(rawBps * codecScale));
    const durationSec = (totalVideoFrames + 1) / fps;
    const estimatedBytes = Math.round((effectiveBps / 8) * durationSec) + 24_000;
    const ratio = (estimatedBytes / Math.max(1, session.originalSize)).toFixed(2);
    return { estimatedBytes, durationSec, ratio };
  }, [
    session,
    totalVideoFrames,
    effectiveColor,
    effectiveGrid,
    sizeMode,
    codecPreference,
    bitrateScale,
    fps,
  ]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    setFileProfile(detectFileProfile(file));
    setErrorMsg(null);
  };

  const handleManualPickPreset = (preset: EncodingPreset) => {
    setTransferMethod(preset.transferMethod);
    setPriority(preset.priority);
    applyPreset(preset);
    setShowAllPresets(false);
  };

  const handleGeneratePdf = async () => {
    if (!selectedFile || !trimmedPassword || isGeneratingPdf) return;
    clearGeneratedPdf();
    setErrorMsg(null);
    setIsGeneratingPdf(true);

    try {
      const pdf = await createLockedPdfVault(selectedFile, trimmedPassword, pdfCompression);
      setGeneratedPdf(pdf);
      const ratio = (pdf.pdfSize / Math.max(1, pdf.originalSize)).toFixed(2);
      setPdfStatus(
        `Locked PDF ready in ${pdf.encodeTimeSec.toFixed(2)}s | ${formatBytes(
          pdf.pdfSize
        )} (${ratio}x original) | Vault ${pdf.sessionId} | ${
          pdf.isCompressed ? "Deflate + AES-256" : "Raw + AES-256"
        }`
      );
    } catch (err) {
      setErrorMsg(`Failed to create Locked PDF: ${(err as Error).message}`);
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleSavePdf = async () => {
    if (!generatedPdf) return;
    setErrorMsg(null);
    try {
      const msg = await saveReconstructedFile(
        generatedPdf.blob,
        generatedPdf.fileName,
        generatedPdf.mimeType
      );
      setPdfStatus(msg);
    } catch (err) {
      setErrorMsg(`Failed to save PDF: ${(err as Error).message}`);
    }
  };

  const handleGenerateVideo = async () => {
    if (!session || isRecording || isPreparing || isPasswordSyncing || !trimmedPassword) return;
    clearGeneratedVideo();
    setErrorMsg(null);
    setIsRecording(true);
    setRecordProgress({ current: 0, total: totalVideoFrames });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const video = await generateQrVideo(session, {
        fps,
        redundancyPct,
        gridSize: effectiveGrid,
        colorMode: effectiveColor,
        sizeMode,
        ecLevel,
        codecPreference,
        keyFrameInterval,
        pxPerMod,
        bitrateScale,
        signal: controller.signal,
        onProgress: (current, total) => setRecordProgress({ current, total }),
      });
      setGeneratedVideo(video);
      const ratio = (video.blob.size / Math.max(1, session.originalSize)).toFixed(2);
      const modeTag = video.colorMode === "rgb" ? "RGB 3x" : "B&W";
      setVideoStatus(
        `${activePreset.name} (AES-256 Locked) | Rendered in ${video.renderTimeSec.toFixed(
          1
        )}s via ${video.engine} | ${formatBytes(
          video.blob.size
        )} (${ratio}x original) | ${modeTag} ${video.gridSize}x${
          video.gridSize
        } (EC-${ecLevel}) | ${video.resolution} | ${formatDuration(video.durationSec)}.`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIsRecording(false);
      abortRef.current = null;
    }
  };

  const handleCancelVideo = () => {
    abortRef.current?.abort();
  };

  const handleSaveVideo = async () => {
    if (!generatedVideo) return;
    setErrorMsg(null);
    try {
      const msg = await saveReconstructedFile(
        generatedVideo.blob,
        generatedVideo.fileName,
        generatedVideo.mimeType
      );
      setVideoStatus(msg);
    } catch (err) {
      setErrorMsg(`Failed to save video: ${(err as Error).message}`);
    }
  };

  const recPct =
    recordProgress.total > 0
      ? Math.round((recordProgress.current / recordProgress.total) * 100)
      : 0;

  const isStreamingParity = session ? dropletCursor >= session.blockCount : false;
  const kbPerFrame = session ? ((session.blockSize * perFrame) / 1024).toFixed(1) : "0";
  const activeCategoryPresets = allPresets.filter(
    (p) => p.category === (fileProfile?.category ?? "binary-app")
  );
  const canGeneratePdf = Boolean(selectedFile && trimmedPassword && !isGeneratingPdf);
  const canGenerateVideo = Boolean(
    session && !isPreparing && !isPasswordSyncing && trimmedPassword.length > 0
  );

  return (
    <div className="panel">
      {/* STEP 1: FILE PICKER */}
      <label className="dropzone">
        <Upload size={28} />
        <span>
          {isPreparing
            ? "Encrypting & building locked LT Fountain blocks..."
            : selectedFile
              ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
              : "1. Select ANY file (ZIP, MP4, PDF, EXE, APK, PNG, DOCX, TXT...)"}
        </span>
        <input type="file" onChange={handleFileChange} hidden />
      </label>

      {fileProfile && (
        <div className="progress-card">
          <div className="meta-row">
            <strong>
              Detected Type: {fileProfile.label} ({fileProfile.extension})
            </strong>
            <span>{formatBytes(fileProfile.sizeBytes)}</span>
          </div>
          <div style={{ fontSize: "0.85rem", opacity: 0.85 }}>{fileProfile.reason}</div>
        </div>
      )}

      {/* STEP 2: SECRET PASSWORD WORD */}
      <div className="progress-card">
        <div className="meta-row">
          <strong>
            <Lock size={15} /> 2. Secret Password Word (Required to Lock &amp; Decode)
          </strong>
          <span style={{ fontSize: "0.8rem", opacity: 0.85 }}>
            {trimmedPassword ? "AES-256 App-Only Lock Ready" : "Required"}
          </span>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <input
            type={showPassword ? "text" : "password"}
            className="text-input"
            placeholder="Enter a secret word (receiver must enter the exact same word)..."
            value={password}
            disabled={isRecording || isGeneratingPdf}
            onChange={(e) => setPassword(e.target.value)}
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
        </div>
      </div>

      {/* STEP 3: OUTPUT FORMAT SWITCHER */}
      <div className="progress-card">
        <div className="meta-row">
          <strong>3. Choose Output Format</strong>
          <span style={{ fontSize: "0.82rem", opacity: 0.85 }}>
            {outputFormat === "pdf"
              ? "Smallest possible storage (~1.00x)"
              : "For screen / camera scanning"}
          </span>
        </div>
        <div className="controls">
          <button
            className={`btn ${outputFormat === "pdf" ? "primary" : ""}`}
            onClick={() => setOutputFormat("pdf")}
            disabled={isRecording || isGeneratingPdf}
          >
            <FileText size={16} /> Locked PDF Vault (1.00x Size)
          </button>
          <button
            className={`btn ${outputFormat === "video" ? "primary" : ""}`}
            onClick={() => setOutputFormat("video")}
            disabled={isRecording || isGeneratingPdf}
          >
            <Film size={16} /> QR Video / Live Scan
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* MODE A: 1.00x LOCKED PDF VAULT                                    */}
      {/* ================================================================= */}
      {outputFormat === "pdf" && (
        <>
          <div className="progress-card">
            <div className="meta-row">
              <strong>PDF Compression Policy</strong>
              <span>Auto-matched to detected file type</span>
            </div>
            <div className="controls">
              {(
                [
                  ["auto", "Auto"],
                  ["max", "Max Deflate (Text/Docs)"],
                  ["none", "Raw Passthrough (Media/ZIP)"],
                ] as [CompressionPolicy, string][]
              ).map(([policy, label]) => (
                <button
                  key={policy}
                  className={`btn ${pdfCompression === policy ? "primary" : ""}`}
                  onClick={() => setPdfCompression(policy)}
                  disabled={isGeneratingPdf}
                >
                  {label}
                </button>
              ))}
            </div>

            {pdfEstimate && (
              <div className="download-box" style={{ marginTop: "0.35rem" }}>
                <div>
                  <strong>
                    Estimated Locked PDF Size: ~{formatBytes(pdfEstimate.estimatedBytes)} (
                    {pdfEstimate.ratioText})
                  </strong>
                  <div style={{ fontSize: "0.82rem", opacity: 0.9 }}>{pdfEstimate.note}</div>
                </div>
                <span style={{ fontWeight: 600 }}>Build time: &lt; 0.3s</span>
              </div>
            )}
          </div>

          <div className="controls">
            <button
              className="btn success"
              onClick={handleGeneratePdf}
              disabled={!canGeneratePdf}
            >
              <FileText size={16} />{" "}
              {!selectedFile
                ? "Select Any File to Create 1.00x Locked PDF"
                : !trimmedPassword
                  ? "Enter a Password Word to Create Locked PDF"
                  : isGeneratingPdf
                    ? "Encrypting & Packing PDF..."
                    : "Generate 1.00x Locked PDF"}
            </button>
          </div>

          {errorMsg && <div className="warning-banner">{errorMsg}</div>}

          {generatedPdf && (
            <div className="progress-card">
              <div className="meta-row">
                <strong>
                  <Lock size={15} /> {generatedPdf.fileName}
                </strong>
                <span>CRC32: {generatedPdf.crc32}</span>
              </div>
              {pdfStatus && <div style={{ fontSize: "0.88rem" }}>{pdfStatus}</div>}
              <div className="download-box">
                <span>
                  Original: <strong>{formatBytes(generatedPdf.originalSize)}</strong> → Locked PDF:{" "}
                  <strong>{formatBytes(generatedPdf.pdfSize)}</strong>
                </span>
                <button className="btn success" onClick={handleSavePdf}>
                  <Download size={16} /> Save {generatedPdf.fileName}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* MODE B: QR VIDEO / LIVE STREAM (27 PRESETS + SIZE/DURATION PREVIEW)*/}
      {/* ================================================================= */}
      {outputFormat === "video" && (
        <>
          <div className="progress-card">
            <div className="meta-row">
              <strong>4. How will the receiver decode this?</strong>
            </div>
            <div className="controls">
              <button
                className={`btn ${transferMethod === "video-file" ? "primary" : ""}`}
                onClick={() => setTransferMethod("video-file")}
                disabled={isRecording}
              >
                <Film size={16} /> Direct Video File
              </button>
              <button
                className={`btn ${transferMethod === "screen-scan" ? "primary" : ""}`}
                onClick={() => setTransferMethod("screen-scan")}
                disabled={isRecording}
              >
                <Monitor size={16} /> Live Screen Scan
              </button>
              <button
                className={`btn ${transferMethod === "camera-scan" ? "primary" : ""}`}
                onClick={() => setTransferMethod("camera-scan")}
                disabled={isRecording}
              >
                <Camera size={16} /> Phone Camera
              </button>
            </div>

            <div className="meta-row" style={{ marginTop: "0.5rem" }}>
              <strong>5. What should encoding prioritize?</strong>
            </div>
            <div className="controls">
              <button
                className={`btn ${priority === "smallest" ? "primary" : ""}`}
                onClick={() => setPriority("smallest")}
                disabled={isRecording}
              >
                <Minimize2 size={16} /> Smallest Video Size
              </button>
              <button
                className={`btn ${priority === "balanced" ? "primary" : ""}`}
                onClick={() => setPriority("balanced")}
                disabled={isRecording}
              >
                <Check size={16} /> Balanced
              </button>
              <button
                className={`btn ${priority === "high-quality" ? "primary" : ""}`}
                onClick={() => setPriority("high-quality")}
                disabled={isRecording}
              >
                <Sparkles size={16} /> High Quality &amp; Reliability
              </button>
            </div>
          </div>

          <div className="progress-card">
            <div className="meta-row">
              <strong>
                Active Preset: {activePreset.name}
                {isCustomOverride ? " (Customized)" : ""}
              </strong>
              <span>
                {codecPreference.toUpperCase()} · {colorMode === "rgb" ? "RGB 3x" : "B&W"} ·{" "}
                {gridSize}x{gridSize} · EC-{ecLevel}
              </span>
            </div>
            <div style={{ fontSize: "0.85rem", opacity: 0.85, marginBottom: "0.35rem" }}>
              {activePreset.tagline}
            </div>
            <div className="meta-row" style={{ fontSize: "0.82rem", opacity: 0.9 }}>
              <span>Deflate: {compression.toUpperCase()}</span>
              <span>Density: {chunkSize} chars/QR</span>
              <span>FPS: {fps}</span>
              <span>LT Parity: +{redundancyPct}%</span>
              <span>Module: {pxPerMod}px</span>
            </div>

            {videoEstimate && (
              <div className="download-box" style={{ marginTop: "0.45rem" }}>
                <span>
                  Estimated MP4: <strong>~{formatBytes(videoEstimate.estimatedBytes)}</strong> (
                  {videoEstimate.ratio}x original)
                </span>
                <span>
                  Duration: <strong>{formatDuration(videoEstimate.durationSec)}</strong> (
                  {totalVideoFrames} frames)
                </span>
              </div>
            )}

            <div className="controls" style={{ marginTop: "0.45rem" }}>
              <button
                className="btn"
                onClick={() => setShowAllPresets((v) => !v)}
                disabled={isRecording}
              >
                <Grid2x2 size={16} /> {showAllPresets ? "Hide Preset Matrix" : "View All 27 Presets"}
              </button>
              <button
                className="btn"
                onClick={() => setShowAdvanced((v) => !v)}
                disabled={isRecording}
              >
                <Sliders size={16} /> {showAdvanced ? "Hide Manual Tweaks" : "Manual Tweaks"}
              </button>
            </div>
          </div>

          {showAllPresets && (
            <div className="progress-card">
              <div className="meta-row">
                <strong>
                  Presets for {fileProfile ? fileProfile.label : "Binary / General"} (9 of 27 total)
                </strong>
              </div>
              <div style={{ display: "grid", gap: "0.45rem", marginTop: "0.4rem" }}>
                {activeCategoryPresets.map((p) => {
                  const selected = p.id === activePreset.id && !isCustomOverride;
                  return (
                    <button
                      key={p.id}
                      className={`btn ${selected ? "primary" : ""}`}
                      style={{
                        justifyContent: "space-between",
                        textAlign: "left",
                        width: "100%",
                      }}
                      onClick={() => handleManualPickPreset(p)}
                    >
                      <span>
                        <strong>{p.name}</strong> ({p.transferMethod} · {p.priority})
                      </span>
                      <span style={{ fontSize: "0.8rem", opacity: 0.9 }}>
                        {p.codecPreference.toUpperCase()} · {p.colorMode.toUpperCase()}{" "}
                        {p.gridSize}x{p.gridSize} · EC-{p.ecLevel} · +{p.redundancyPct}% LT
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {showAdvanced && (
            <div className="progress-card">
              <div className="controls">
                <button
                  className={`btn ${colorMode === "rgb" ? "primary" : ""}`}
                  onClick={() => {
                    setColorMode("rgb");
                    setIsCustomOverride(true);
                  }}
                  disabled={isRecording}
                >
                  <Palette size={16} /> RGB 3x
                </button>
                <button
                  className={`btn ${colorMode === "bw" ? "primary" : ""}`}
                  onClick={() => {
                    setColorMode("bw");
                    setIsCustomOverride(true);
                  }}
                  disabled={isRecording}
                >
                  <Contrast size={16} /> B&amp;W
                </button>
                <button
                  className={`btn ${gridSize === 2 ? "primary" : ""}`}
                  onClick={() => {
                    setGridSize(2);
                    setIsCustomOverride(true);
                  }}
                  disabled={isRecording}
                >
                  <Grid2x2 size={16} /> 2x2
                </button>
                <button
                  className={`btn ${gridSize === 1 ? "primary" : ""}`}
                  onClick={() => {
                    setGridSize(1);
                    setIsCustomOverride(true);
                  }}
                  disabled={isRecording}
                >
                  <Square size={16} /> 1x1
                </button>
                <button
                  className={`btn ${sizeMode === "compact" ? "primary" : ""}`}
                  onClick={() => {
                    setSizeMode("compact");
                    setIsCustomOverride(true);
                  }}
                  disabled={isRecording}
                >
                  <Minimize2 size={16} /> Compact
                </button>
                <button
                  className={`btn ${sizeMode === "clarity" ? "primary" : ""}`}
                  onClick={() => {
                    setSizeMode("clarity");
                    setIsCustomOverride(true);
                  }}
                  disabled={isRecording}
                >
                  <Sparkles size={16} /> Clarity
                </button>
              </div>

              <div className="controls" style={{ marginTop: "0.5rem" }}>
                {(["av1", "vp9", "h264"] as CodecPreference[]).map((c) => (
                  <button
                    key={c}
                    className={`btn ${codecPreference === c ? "primary" : ""}`}
                    onClick={() => {
                      setCodecPreference(c);
                      setIsCustomOverride(true);
                    }}
                    disabled={isRecording}
                  >
                    Codec: {c.toUpperCase()}
                  </button>
                ))}
                {(["L", "M", "Q"] as QrEcLevel[]).map((ec) => (
                  <button
                    key={ec}
                    className={`btn ${ecLevel === ec ? "primary" : ""}`}
                    onClick={() => {
                      setEcLevel(ec);
                      setIsCustomOverride(true);
                    }}
                    disabled={isRecording}
                  >
                    EC-{ec}
                  </button>
                ))}
              </div>

              <div className="controls" style={{ marginTop: "0.5rem" }}>
                <label className="slider-label">
                  LT Parity: +{redundancyPct}%
                  <input
                    type="range"
                    min={0}
                    max={60}
                    step={5}
                    value={redundancyPct}
                    disabled={isRecording}
                    onChange={(e) => {
                      setRedundancyPct(Number(e.target.value));
                      setIsCustomOverride(true);
                    }}
                  />
                </label>

                <label className="slider-label">
                  FPS: {fps}
                  <input
                    type="range"
                    min={2}
                    max={24}
                    value={fps}
                    disabled={isRecording}
                    onChange={(e) => {
                      setFps(Number(e.target.value));
                      setIsCustomOverride(true);
                    }}
                  />
                </label>

                <label className="slider-label">
                  Density: {chunkSize} chars/QR
                  <input
                    type="range"
                    min={600}
                    max={2600}
                    step={200}
                    value={chunkSize}
                    disabled={isRecording}
                    onChange={(e) => {
                      setChunkSize(Number(e.target.value));
                      setIsCustomOverride(true);
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          <div className="controls">
            {!isRecording ? (
              <button
                className="btn success"
                onClick={handleGenerateVideo}
                disabled={!canGenerateVideo}
              >
                <Film size={16} />{" "}
                {!selectedFile
                  ? "Select Any File to Generate Locked QR Video"
                  : !trimmedPassword
                    ? "Enter a Password Word to Lock & Generate"
                    : isPreparing || isPasswordSyncing
                      ? "Encrypting File..."
                      : `Generate Locked Video with "${activePreset.name}" (${totalVideoFrames} frame${
                          totalVideoFrames === 1 ? "" : "s"
                        })`}
              </button>
            ) : (
              <button className="btn danger" onClick={handleCancelVideo}>
                <XCircle size={16} /> Cancel Rendering
              </button>
            )}
          </div>

          {selectedFile && selectedFile.size > 15 * 1024 * 1024 && (
            <div className="warning-banner">
              <AlertTriangle size={18} />
              <span>
                Large file ({formatBytes(selectedFile.size)} = {totalVideoFrames} frames at{" "}
                {kbPerFrame} KB/frame). For smallest storage, switch to{" "}
                <strong>Locked PDF Vault (1.00x Size)</strong> above.
              </span>
            </div>
          )}

          {errorMsg && <div className="warning-banner">{errorMsg}</div>}

          {isRecording && (
            <div className="progress-card">
              <div className="meta-row">
                <strong>Encoding Locked {activePreset.name}...</strong>
                <span>
                  {recordProgress.current} / {recordProgress.total} frames ({recPct}%)
                </span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${recPct}%` }} />
              </div>
            </div>
          )}

          {generatedVideo && (
            <div className="progress-card">
              <div className="preview-box">
                <video src={generatedVideo.url} controls loop playsInline />
              </div>
              {videoStatus && <div className="meta-row">{videoStatus}</div>}
              <div className="controls">
                <button className="btn success" onClick={handleSaveVideo}>
                  <Download size={16} /> Save {generatedVideo.fileName}
                </button>
              </div>
            </div>
          )}

          {session && (
            <div className="qr-stage">
              <div className="qr-box">
                <canvas
                  ref={canvasRef}
                  style={{ maxWidth: "100%", height: "auto", display: "block" }}
                />
              </div>

              <div className="meta-row">
                <span>
                  <Lock size={15} /> FQR4 AES-256 Locked
                </span>
                <span>
                  <FileCheck size={16} />{" "}
                  {isStreamingParity
                    ? `LT Parity #${dropletCursor - session.blockCount + 1}`
                    : `Block ${dropletCursor + 1} / ${session.blockCount}`}{" "}
                  ({kbPerFrame} KB/frame)
                </span>
                <span>
                  {formatBytes(session.originalSize)}
                  {session.isCompressed
                    ? ` -> ${formatBytes(session.compressedSize)} (Deflate)`
                    : " (Raw)"}
                </span>
                <span>CRC: {session.crc32}</span>
              </div>

              {session.blockCount > perFrame && (
                <div className="controls">
                  <button
                    className="btn"
                    onClick={() => setPlaying((p) => !p)}
                    disabled={isRecording}
                  >
                    {playing ? <Pause size={16} /> : <Play size={16} />}
                    {playing ? "Pause Preview" : "Play Preview"}
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};