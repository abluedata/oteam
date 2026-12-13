import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const dashboardSrc = path.resolve(__dirname, "../dashboard/src");

export default defineConfig({
  plugins: [react()],
  define: {
    BASE_URL: JSON.stringify(""),
  },
  resolve: {
    alias: {
      "@dashboard": dashboardSrc,
    },
    dedupe: ["react", "react-dom", "i18next", "react-i18next", "lucide-react"],
  },
  server: {
    host: "0.0.0.0",
    port: 5178,
    fs: {
      allow: [path.resolve(__dirname, "..")],
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    cssMinify: true,
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom"],
          "i18n-vendor": ["i18next", "react-i18next"],
          "icons-vendor": ["lucide-react"],
          "cap-vendor": [
            "@capacitor/core",
            "@capacitor/app",
            "@capacitor/haptics",
            "@capacitor/status-bar",
          ],
        },
      },
    },
  },
});
