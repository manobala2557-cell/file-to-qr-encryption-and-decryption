import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.fileqr.transfer",
  appName: "FileQR",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
};

export default config;