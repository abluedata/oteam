import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.oteam.mobile",
  appName: "Oteam",
  webDir: "dist",
  server: {
    // The relay accepts WebSocket connections from this origin only.
    hostname: "oteam.ablue.top",
    androidScheme: "https",
    cleartext: true,
  },
  android: {
    backgroundColor: "#ffffff",
    allowMixedContent: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#4f46e5",
      overlaysWebView: false,
    },
    Keyboard: {
      resize: "body",
      resizeOnFullScreen: true,
    },
  },
};

export default config;
