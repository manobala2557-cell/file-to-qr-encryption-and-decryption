import React, { useEffect, useState } from "react";
import { QrCode, ShieldCheck } from "lucide-react";

interface SplashScreenProps {
  onComplete: () => void;
  durationMs?: number;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({
  onComplete,
  durationMs = 1750,
}) => {
  const [exiting, setExiting] = useState(false);
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    const fadeStartMs = Math.max(600, durationMs - 420);
    const fadeTimer = window.setTimeout(() => setExiting(true), fadeStartMs);
    const doneTimer = window.setTimeout(() => onComplete(), durationMs);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [durationMs, onComplete]);

  const handleSkip = () => {
    if (exiting) return;
    setExiting(true);
    window.setTimeout(onComplete, 300);
  };

  return (
    <div
      className={`splash-overlay ${exiting ? "splash-exit" : ""}`}
      role="status"
      aria-live="polite"
      aria-label="Loading FileQR"
      onClick={handleSkip}
    >
      <div className="splash-card">
        <div className="splash-logo-wrap">
          <span className="splash-ring splash-ring-outer" aria-hidden="true" />
          <span className="splash-ring splash-ring-inner" aria-hidden="true" />

          <div className="splash-logo-frame">
            {!logoError ? (
              <img
                src="./icon.png"
                alt="FileQR Logo"
                className="splash-logo-img"
                onError={() => setLogoError(true)}
              />
            ) : (
              <QrCode size={68} color="#FFDBBB" strokeWidth={1.75} />
            )}
            <span className="splash-scan-beam" aria-hidden="true" />
          </div>
        </div>

        <div className="splash-text">
          <h1 className="splash-title">FileQR</h1>
          <p className="splash-subtitle">
            <ShieldCheck size={14} /> Offline AES-256 Vault &amp; LT Fountain Engine
          </p>
        </div>

        <div className="splash-loader-track" aria-hidden="true">
          <div
            className="splash-loader-fill"
            style={{ animationDuration: `${Math.max(500, durationMs - 450)}ms` }}
          />
        </div>
      </div>
    </div>
  );
};