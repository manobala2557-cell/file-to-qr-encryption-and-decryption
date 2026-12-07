import React, { useState } from "react";
import {
  Info,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  FileText,
  Film,
  Camera,
  HardDrive,
  Lock,
} from "lucide-react";

export const LimitationsGuide: React.FC = () => {
  const [expanded, setExpanded] = useState(true);

  return (
    <section className="panel limits-panel" aria-label="Method Guide and Project Limitations">
      <div className="limits-header">
        <div className="limits-title">
          <Info size={18} />
          <div>
            <strong>Method Guide &amp; Project Limitations</strong>
            <div className="limits-subtitle">
              Choose the right transfer format based on file size, storage limits, and device.
            </div>
          </div>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          {expanded ? "Hide Guide" : "Show Guide"}
        </button>
      </div>

      {expanded && (
        <>
          <div className="limits-table-wrap">
            <table className="limits-table">
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Output Size</th>
                  <th>Recommended File Size</th>
                  <th>Key Limitation</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <strong>Locked PDF Vault</strong>
                  </td>
                  <td>~1.00x (smaller for text/code)</td>
                  <td>Up to 50 MB (Android) / 100 MB (PC)</td>
                  <td>Share the .pdf directly; screenshots or re-printing destroy data.</td>
                </tr>
                <tr>
                  <td>
                    <strong>QR Video (Direct File)</strong>
                  </td>
                  <td>~1.5x - 3.0x on media/ZIP</td>
                  <td>Under 15 MB</td>
                  <td>Always larger than already-compressed inputs due to pixel encoding.</td>
                </tr>
                <tr>
                  <td>
                    <strong>Live Screen Scan</strong>
                  </td>
                  <td>Live stream (no storage)</td>
                  <td>Under 5 MB</td>
                  <td>Needs +20-30% LT Parity; mobile browsers need the Android APK.</td>
                </tr>
                <tr>
                  <td>
                    <strong>Phone Camera Scan</strong>
                  </td>
                  <td>Live stream (no storage)</td>
                  <td>Under 500 KB</td>
                  <td>B&amp;W 1x1 only; slow transfer speed and sensitive to glare/blur.</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="limits-grid">
            <div className="limit-item">
              <div className="limit-item-head">
                <Film size={16} />
                <strong>Why QR Videos Use More Space</strong>
              </div>
              <p>
                Encrypted bytes cannot be compressed further, and rendering QR squares into video
                pixels adds codec overhead. Already-compressed files (.mp4, .zip, .jpg, .pdf, .apk)
                produce videos 1.5x-3.0x larger. Use <strong>Locked PDF Vault</strong> whenever you
                can share a file directly.
              </p>
            </div>

            <div className="limit-item">
              <div className="limit-item-head">
                <FileText size={16} />
                <strong>Locked PDF Sharing Rules</strong>
              </div>
              <p>
                Locked PDFs store raw encrypted bytes inside the PDF binary stream (~2.6 KB
                overhead). They survive WhatsApp, Telegram, Gmail, and Drive intact, but{" "}
                <strong>do not</strong> screenshot, print, or re-export ("Print to PDF") them.
              </p>
            </div>

            <div className="limit-item">
              <div className="limit-item-head">
                <Camera size={16} />
                <strong>RGB 3x vs. Camera &amp; Chat Compression</strong>
              </div>
              <p>
                RGB 3x packs 12 QRs/frame for direct video or sharp screen capture, but room
                lighting shifts camera colors—switch to <strong>B&amp;W 1x1</strong> for phone
                cameras. Send QR videos as <strong>Documents</strong> so chat apps do not blur the
                squares.
              </p>
            </div>

            <div className="limit-item">
              <div className="limit-item-head">
                <HardDrive size={16} />
                <strong>Memory, Browser &amp; Codec Limits</strong>
              </div>
              <p>
                Files are processed in device RAM; very large files (&gt;50 MB on mobile) can crash
                WebViews. Offline AV1/VP9 encoding depends on device WebCodecs support—unsupported
                devices fall back to H.264 or slower real-time MediaRecorder.
              </p>
            </div>

            <div className="limit-item">
              <div className="limit-item-head">
                <Lock size={16} />
                <strong>Strict Password Word Requirement</strong>
              </div>
              <p>
                Files are encrypted offline with AES-256-GCM + PBKDF2 and can only be opened inside
                FileQR. There is <strong>no password reset or recovery</strong>—if the exact word is
                forgotten, the transfer cannot be unlocked.
              </p>
            </div>

            <div className="limit-item">
              <div className="limit-item-head">
                <AlertTriangle size={16} />
                <strong>Quick Rule of Thumb</strong>
              </div>
              <p>
                <strong>Smallest space / big files:</strong> Locked PDF Vault.{" "}
                <strong>Air-gapped screen-to-screen:</strong> QR Video (RGB 3x + 2x2 + 20% LT).{" "}
                <strong>Quick phone-to-phone without files:</strong> B&amp;W 1x1 Camera Scan.
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
};