import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export interface ScreenQrPlugin {
  startScreenScan(): Promise<{ started: boolean }>;
  stopScreenScan(): Promise<void>;
  saveToDownloads(options: {
    fileName: string;
    mimeType: string;
    base64Data: string;
  }): Promise<{ uri: string; location: string }>;
  addListener(
    eventName: "qrFrame",
    listenerFunc: (data: { rawValue: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "scanStopped",
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
}

export const ScreenQr = registerPlugin<ScreenQrPlugin>("ScreenQr");