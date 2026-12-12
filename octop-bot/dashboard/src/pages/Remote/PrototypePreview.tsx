import { useState } from "react";
import { useTranslation } from "react-i18next";
import styles from "./Remote.module.less";

const fields = [
  "title",
  "label",
  "confirm",
  "initial",
  "result",
  "denied",
  "endpoint",
] as const;
type Preview = Record<(typeof fields)[number], string>;

// A preview is a local state transition. No markup, navigation or API calls from the model.
function readBlock(text: string): Preview | undefined {
  if (text.length > 4800) return;
  const match = /^\s*```oteam-prototype\s+(\{[\s\S]*\})\s*```\s*$/.exec(text);
  if (!match) return;
  try {
    const value = JSON.parse(match[1]) as Preview;
    if (
      Object.keys(value).length !== fields.length ||
      fields.some(
        (key) =>
          typeof value[key] !== "string" ||
          !value[key].trim() ||
          value[key].length > (key === "endpoint" ? 120 : 80) ||
          /[<>]/.test(value[key]),
      )
    )
      return;
    if (
      !/^(\/[a-z][a-z0-9-]*){1,6}$/.test(value.endpoint) ||
      value.initial === value.result
    )
      return;
    return value;
  } catch {
    return;
  }
}

export function PrototypePreview({ text }: { text: string }) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<"initial" | "confirm" | "done" | "denied">(
    "initial",
  );
  const item = readBlock(text);
  if (!item) return <p>{text}</p>;
  const changed = stage === "done" || stage === "denied";
  return (
    <section className={styles.preview}>
      <small>{t("remote.previewHint")}</small>
      <strong>{item.title}</strong>
      <span aria-live="polite">{changed ? item.result : item.initial}</span>
      {stage === "denied" && <p role="status">{item.denied}</p>}
      {stage === "confirm" && <p>{item.confirm}</p>}
      <div className={styles.actions}>
        {stage === "confirm" ? (
          <>
            <button
              type="button"
              className={styles.primary}
              onClick={() => setStage("done")}
            >
              {t("remote.previewApply")}
            </button>
            <button type="button" onClick={() => setStage("initial")}>
              {t("remote.cancel")}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setStage(changed ? "denied" : "confirm")}
          >
            {item.label}
          </button>
        )}
        {changed && (
          <button type="button" onClick={() => setStage("initial")}>
            {t("remote.previewReset")}
          </button>
        )}
      </div>
      <code>POST {item.endpoint}</code>
    </section>
  );
}
