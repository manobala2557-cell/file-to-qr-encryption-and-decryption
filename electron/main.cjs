const { app, BrowserWindow, desktopCapturer, session } = require("electron");
const path = require("path");
const fs = require("fs");

if (process.platform === "win32") {
  app.setAppUserModelId("com.fileqr.transfer");
}

function resolveAppIcon() {
  const candidates = app.isPackaged
    ? [
        path.join(__dirname, "../dist/icon.png"),
        path.join(process.resourcesPath, "icon.png"),
      ]
    : [
        path.join(__dirname, "../public/icon.png"),
        path.join(__dirname, "../dist/icon.png"),
        path.join(__dirname, "../build/icon.png"),
      ];

  return candidates.find((iconPath) => fs.existsSync(iconPath));
}

function createWindow() {
  const iconPath = resolveAppIcon();

  const win = new BrowserWindow({
    width: 1080,
    height: 840,
    minWidth: 720,
    minHeight: 600,
    title: "FileQR",
    backgroundColor: "#F6F0EA",
    autoHideMenuBar: true,
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL || !app.isPackaged) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL || "http://localhost:5173");
  } else {
    win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(() => {
  // Enable getDisplayMedia() inside Electron desktop builds
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ["screen", "window"] })
      .then((sources) => {
        if (sources.length > 0) {
          callback({ video: sources[0] });
        } else {
          callback({});
        }
      })
      .catch(() => callback({}));
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});