// Build the phone page only. No dashboard shell, privileged bootstrap or worker.
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../dashboard/", import.meta.url));
const require = createRequire(path.join(root, "package.json"));
const { build } = await import(pathToFileURL(require.resolve("vite")).href);
if (process.argv.length !== 3)
  throw new Error("Usage: node scripts/build_phone.mjs <empty directory>");
const out = path.resolve(process.argv[2]);
await mkdir(out, { recursive: true });
if ((await readdir(out)).length)
  throw new Error("Use a new, empty output directory.");

const resources = {};
for (const locale of ["zh", "en"]) {
  const file = path.join(root, "src/locales", locale + ".json");
  const { remote } = JSON.parse(await readFile(file, "utf8"));
  resources[locale] = { translation: { remote } };
}
const entry = path.join(root, "src/phone-entry.js");
const bundle = await build({
  root,
  configFile: false,
  envFile: false,
  publicDir: false,
  logLevel: "error",
  define: {
    BASE_URL: JSON.stringify(""),
    "import.meta.env.OTEAM_CLOUD_ONLY": JSON.stringify(process.env.OTEAM_CLOUD_ONLY === "1"),
  },
  esbuild: { jsx: "automatic" },
  plugins: [
    {
      name: "phone-entry",
      resolveId: (id) => (id === entry ? entry : null),
      load: (id) =>
        id === entry
          ? `
        import {createElement} from "react";
        import {createRoot} from "react-dom/client";
        import i18n from "i18next";
        import {initReactI18next} from "react-i18next";
        import "./styles/theme-vars.css";
        import PhonePage from "./pages/Remote/PhonePage";
        const lng = navigator.language.startsWith("zh") ? "zh" : "en";
        document.documentElement.lang = lng;
        i18n.use(initReactI18next).init({
          resources: ${JSON.stringify(resources)},
          lng, fallbackLng: "en", interpolation: {escapeValue: false},
        }).then(() => createRoot(document.getElementById("root")).render(createElement(PhonePage)));
      `
          : null,
    },
  ],
  build: {
    write: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: entry,
      output: {
        entryFileNames: "phone.js",
        assetFileNames: "phone.[ext]",
        inlineDynamicImports: true,
      },
    },
  },
});

const baseStyle = `
* {box-sizing:border-box}
body {margin:0;font-family:system-ui,sans-serif}
:root {--safe-area-top:env(safe-area-inset-top,0px);--safe-area-bottom:env(safe-area-inset-bottom,0px);
--safe-area-left:env(safe-area-inset-left,0px);--safe-area-right:env(safe-area-inset-right,0px)}
`;
for (const name of ["phone.js", "phone.css"]) {
  const file = bundle.output.find((item) => item.fileName === name);
  if (!file) throw new Error("Missing " + name);
  const data = file.type === "chunk" ? file.code : baseStyle + file.source;
  await writeFile(path.join(out, name), data, { flag: "wx" });
}
for (const name of ["phone.webmanifest", "pwa-192.png", "pwa-512.png"]) {
  await copyFile(path.join(root, "public", name), path.join(out, name));
}
console.log("Phone bundle", out);
