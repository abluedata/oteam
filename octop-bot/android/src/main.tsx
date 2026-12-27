import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import zhLocale from "@dashboard/locales/zh.json";
import enLocale from "@dashboard/locales/en.json";
import "@dashboard/styles/theme-vars.css";
import "./theme.css";
import App from "./App";

const RemotePreview = lazy(() => import("./prototype/RemotePreview"));
const showRemotePreview =
  new URLSearchParams(window.location.search).get("preview") === "remote";

const lng = navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
document.documentElement.lang = lng;

void i18n
  .use(initReactI18next)
  .init({
    resources: {
      zh: {
        translation: {
          remote: zhLocale.remote,
          workspaceApps: zhLocale.workspaceApps,
        },
      },
      en: {
        translation: {
          remote: enLocale.remote,
          workspaceApps: enLocale.workspaceApps,
        },
      },
    },
    lng,
    fallbackLng: "en",
    interpolation: { escapeValue: false },
  })
  .then(() => {
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        {showRemotePreview ? (
          <Suspense fallback={null}>
            <RemotePreview />
          </Suspense>
        ) : (
          <App />
        )}
      </StrictMode>,
    );
  });
