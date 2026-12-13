import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import zhLocale from "@dashboard/locales/zh.json";
import enLocale from "@dashboard/locales/en.json";
import "@dashboard/styles/theme-vars.css";
import "./theme.css";
import App from "./App";

const lng = navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
document.documentElement.lang = lng;

void i18n
  .use(initReactI18next)
  .init({
    resources: {
      zh: { translation: { remote: zhLocale.remote } },
      en: { translation: { remote: enLocale.remote } },
    },
    lng,
    fallbackLng: "en",
    interpolation: { escapeValue: false },
  })
  .then(() => {
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
