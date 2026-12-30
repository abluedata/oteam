import { useEffect, useRef, useState } from "react";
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
  narrow: boolean;
  audience: AppAudience;
  template: AppTemplate;
  catalog?: AppCatalog;
  busy: boolean;
  notice: string;
  onAudienceChange: (value: AppAudience) => void;
  onTemplateChange: (value: AppTemplate) => void;
  onClose: () => void;
  onCreate: (draft: AppDraft, preview: boolean) => void;
  onSaveSettings: (value: AppSettings) => void;
  onResetPins: () => void;
}

export function AppsPageModals({
  modal,
  narrow,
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

  const dialog = useRef<HTMLDialogElement>(null);
  const [dirty, setDirty] = useState(false);
  const discard = () => !dirty || window.confirm(t("workspaceApps.discard"));
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    const title = element.querySelector<HTMLInputElement>('input[type="text"]');
    if (title && !title.value) title.focus();
    return () => element.close();
  }, [modal]);

  if (!modal) return null;

  const choices: AppTemplate[] = ["blank", ...templates[audience]];
  const name = (id: AppTemplate) =>
    id === "blank" ? t("workspaceApps.blank") : example(t, id).title;
  const choose = (id: AppTemplate) => {
    if (!busy && template !== id && discard()) onTemplateChange(id);
  };
  const heading =
    modal === "create"
      ? t("workspaceApps.createApp")
      : modal === "settings"
      ? t("workspaceApps.settings")
      : t("workspaceApps.help");

  return (
    <dialog
      ref={dialog}
      className={styles.backdrop}
      aria-label={heading}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy && discard()) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy && discard())
          onClose();
      }}
    >
      <div className={styles.modal}>
        <header className={styles.modalHead}>
          <h2>{heading}</h2>
          <button
            type="button"
            className={styles.iconBtn}
            disabled={busy}
            aria-label={t("workspaceApps.close")}
            onClick={() => {
              if (discard()) onClose();
            }}
          >
            <X size={17} />
          </button>
        </header>

        {notice && (
          <div className={styles.error} role="alert">
            {notice}
          </div>
        )}

        <div
          className={cx(
            styles.modalBody,
            modal === "create" && styles.createBody,
          )}
        >
          {modal === "create" && (
            <>
              <div className={cx(styles.modalField, styles.audience)}>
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
                        if (value === audience || !discard()) return;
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
                {narrow ? (
                  <select
                    value={template}
                    aria-label={t("workspaceApps.chooseTemplate")}
                    disabled={busy}
                    onChange={(event) =>
                      choose(event.target.value as AppTemplate)
                    }
                  >
                    {choices.map((id) => (
                      <option key={id} value={id}>
                        {name(id)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className={styles.templateChips}>
                    {choices.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={styles.chip}
                        aria-pressed={template === id}
                        disabled={busy}
                        onClick={() => choose(id)}
                      >
                        {name(id)}
                      </button>
                    ))}
                  </div>
                )}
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
                  onCancel={() => {
                    if (discard()) onClose();
                  }}
                  onDirty={setDirty}
                  onExample={onTemplateChange}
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
    </dialog>
  );
}
