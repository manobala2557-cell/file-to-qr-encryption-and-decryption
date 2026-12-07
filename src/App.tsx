import React, { useCallback, useState } from "react";
import { Upload, Download, ShieldCheck, QrCode } from "lucide-react";
import { EncoderView } from "./components/EncoderView";
import { DecoderView } from "./components/DecoderView";
import { LimitationsGuide } from "./components/LimitationsGuide";
import { SplashScreen } from "./components/SplashScreen";

type ActiveTab = "send" | "receive";

export const App: React.FC = () => {
  const [tab, setTab] = useState<ActiveTab>("send");
  const [showSplash, setShowSplash] = useState(true);

  const handleSplashComplete = useCallback(() => {
    setShowSplash(false);
  }, []);

  return (
    <>
      {showSplash && <SplashScreen onComplete={handleSplashComplete} durationMs={3000} />}

      <div className="app-shell">
        <header className="app-header">
          <div>
            <h1 style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <QrCode size={24} /> FileQR
            </h1>
            <p>Offline AES-256 Locked PDF Vault &amp; LT Fountain QR Video Transfer</p>
          </div>

          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.4rem",
              padding: "0.35rem 0.7rem",
              borderRadius: "999px",
              background: "rgba(255, 219, 187, 0.16)",
              border: "1px solid rgba(255, 219, 187, 0.35)",
              color: "#FFDBBB",
              fontSize: "0.8rem",
              fontWeight: 600,
            }}
          >
            <ShieldCheck size={15} /> FQR4 Offline Locked
          </span>
        </header>

        <nav className="tabs" role="tablist" aria-label="Transfer Mode">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "send"}
            className={`tab ${tab === "send" ? "active" : ""}`}
            onClick={() => setTab("send")}
          >
            <Upload size={17} /> Send / Lock File
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "receive"}
            className={`tab ${tab === "receive" ? "active" : ""}`}
            onClick={() => setTab("receive")}
          >
            <Download size={17} /> Receive / Unlock
          </button>
        </nav>

        <main>{tab === "send" ? <EncoderView /> : <DecoderView />}</main>

        <LimitationsGuide />
      </div>
    </>
  );
};

export default App;