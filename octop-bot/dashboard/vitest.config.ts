/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import os from "node:os";
import path from "path";

/**
 * Standalone Vitest config — kept separate from ``vite.config.ts`` so:
 * 1. The PWA plugin and SPA build tweaks don't run for unit tests
 *    (they pull heavy deps and slow startup by ~3 s).
 * 2. We can keep ``test.environment`` / ``setupFiles`` in one obvious
 *    place without polluting the prod build config.
 */
const hostParallelism = os.availableParallelism?.() ?? os.cpus().length;
const resolveMaxWorkers = (): number => {
  const rawOverride = Number.parseInt(process.env.VITEST_MAX_THREADS ?? "", 10);
  if (Number.isFinite(rawOverride) && rawOverride > 0) {
    return Math.min(rawOverride, hostParallelism);
  }
  const profile = (process.env.OCTOP_TEST_PROFILE ?? "").trim().toLowerCase();
  if (profile === "cool") {
    return Math.min(2, hostParallelism);
  }
  if (profile === "max" || process.env.CI) {
    return Math.min(4, hostParallelism);
  }
  if (process.platform === "darwin") {
    if (os.loadavg()[0] >= 10) {
      return Math.min(2, hostParallelism);
    }
    return Math.min(3, hostParallelism);
  }
  return Math.min(4, hostParallelism);
};

export default defineConfig({
  plugins: [react(), svgr()],
  resolve: {
    // Prebundle ESM entry points so named exports remain mockable.
    mainFields: ["module", "main"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react-router", "react-router-dom"],
  },
  test: {
    globalSetup: ["./vitest.heavyLock.ts"],
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    pool: "threads",
    minWorkers: 1,
    maxWorkers: resolveMaxWorkers(),
    deps: {
      optimizer: {
        web: {
          enabled: true,
          include: [
            "antd",
            "@ant-design/icons",
            "lucide-react",
            "@testing-library/react",
            "@testing-library/user-event",
          ],
          exclude: ["react-dom"],
        },
      },
    },
    testTimeout: 30000,
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/pages/Agent/Memory/**"],
    },
  },
});
