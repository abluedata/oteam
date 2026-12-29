import { useEffect } from "react";
import cx from "classnames";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppAudience,
  AppCatalog,
  AppDraft,
  AppSettings,
  AppTemplate,
} from "../../api/modules/workspaceApps";
import { AppForm, AppSettingsForm } from "./AppForms";
import { example, templates } from "./templates";
import libraryStyles from "./library.module.less";
import styles from "./AppsPageModals.module.less";

export type AppsModalKind = "create" | "settings" | "help" | null;

interface Props {
  modal: AppsModalKind;
  audience: AppAudience;
  template: AppTemplate;
  catalog?: AppCatalog;
  busy: boolean;
  notice: string;
  onAudienceChange: (value: AppAudience) => void;
  onTemplateChange: (value: AppTemplate) => void;
  onClose: () => void;
  onCreate: (draft: AppDraft) => void;
  onSaveSettings: (value: AppSettings) => void;
  onResetPins: () => void;
}

export function AppsPageModals({
  modal,
  audience,
  template,
  catalog,
  busy,
  notice,
  onAudienceChange,
  onTemplateChange,
  onClose,
  onCreate,
  onSaveSettings,
  onResetPins,
}: Props) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modal, busy, onClose]);

  if (!modal) return null;

  const heading =
    modal === "create"
      ? t("workspaceApps.createApp")
      : modal === "settings"
      ? t("workspaceApps.settings")
      : t("workspaceApps.help");

  return (
    <div
      className={styles.backdrop}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        aria-busy={busy}
        className={styles.modal}
      >
        <header className={styles.modalHead}>
          <h2>{heading}</h2>
          <button
            type="button"
            className={styles.iconBtn}
            disabled={busy}
            aria-label={t("workspaceApps.close")}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>

        {notice && (
          <div className={styles.error} role="alert">
            {notice}
          </div>
        )}

        <div className={styles.modalBody}>
          {modal === "create" && (
            <>
              <div className={styles.modalField}>
                <span>{t("workspaceApps.audience")}</span>
                <div className={styles.tabs}>
                  {(["internal", "external"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={styles.tabBtn}
                      aria-pressed={audience === value}
                      disabled={busy}
                      onClick={() => {
                        onAudienceChange(value);
                        onTemplateChange("blank");
                      }}
                    >
                      {t(`workspaceApps.${value}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.modalField}>
                <span>{t("workspaceApps.chooseTemplate")}</span>
                <div className={styles.templateChips}>
                  <button
                    type="button"
                    className={styles.chip}
                    aria-pressed={template === "blank"}
                    disabled={busy}
                    onClick={() => onTemplateChange("blank")}
                  >
                    {t("workspaceApps.blank")}
                  </button>
                  {templates[audience].map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={styles.chip}
                      aria-pressed={template === id}
                      disabled={busy}
                      onClick={() => onTemplateChange(id)}
                    >
                      {example(t, id).title}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className={cx(
                  styles.modalFormWrap,
                  libraryStyles.controlsScope,
                )}
              >
                <AppForm
                  key={`${audience}:${template}`}
                  audience={audience}
                  initial={template}
                  busy={busy}
                  onCreate={onCreate}
                  onCancel={onClose}
                />
              </div>
            </>
          )}

          {modal === "settings" && catalog && (
            <div
              className={cx(styles.modalFormWrap, libraryStyles.controlsScope)}
            >
              <AppSettingsForm
                catalog={catalog}
                busy={busy}
                onSave={onSaveSettings}
                onReset={onResetPins}
              />
            </div>
          )}

          {modal === "help" && (
            <div className={styles.helpList}>
              {["start", "use", "publish", "privacy"].map((id) => (
                <section key={id}>
                  <strong>{t(`workspaceApps.helpText.${id}Title`)}</strong>
                  <p>{t(`workspaceApps.helpText.${id}`)}</p>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
