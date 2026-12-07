import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { ScreenQr } from "../plugins/screenQr";

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function saveReconstructedFile(
  blob: Blob,
  fileName: string,
  mimeType: string
): Promise<string> {
  const safeName = fileName.replace(/[\\/:*?"<>|]/g, "_") || "transfer.bin";

  if (Capacitor.isNativePlatform()) {
    const base64Data = await blobToBase64(blob);

    // 1. Android 10+: Write directly into public Downloads/FileQR via MediaStore
    if (Capacitor.getPlatform() === "android") {
      try {
        const res = await ScreenQr.saveToDownloads({
          fileName: safeName,
          mimeType: mimeType || "application/octet-stream",
          base64Data,
        });
        return `Saved to ${res.location}`;
      } catch {
        // Fall through to @capacitor/filesystem
      }
    }

    // 2. Capacitor Filesystem fallback (omit encoding to write raw binary from Base64)
    const saved = await Filesystem.writeFile({
      path: `FileQR/${safeName}`,
      data: base64Data,
      directory: Directory.Documents,
      recursive: true,
    });
    return `Saved to Documents/FileQR/${safeName} (${saved.uri})`;
  }

  // 3. Web & Electron Desktop
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  return `Downloaded ${safeName}`;
}