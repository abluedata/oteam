import { useEffect, useState } from "react";
import { ChevronRight, Lightbulb, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppAudience,
  AppCatalog,
  AppDraft,
  AppSettings,
  AppTemplate,
} from "../../api/modules/workspaceApps";
import { example, starterHtml, templates } from "./templates";
import styles from "./library.module.less";

export function TemplateChoices({
  audience,
  onChoose,
}: {
  audience: AppAudience;
  onChoose: (template: AppTemplate) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.templates}>
      {templates[audience].map((id) => {
        const { title, brief } = example(t, id);
        return (
          <button
            key={id}
            type="button"
            title={brief}
            onClick={() => onChoose(id)}
          >
            <span className={styles.summary}>
              <strong>{title}</strong>
              <small>{brief}</small>
            </span>
            <ChevronRight size={15} />
          </button>
        );
      })}
    </div>
  );
}

export function AppForm({
  audience,
  initial,
  busy,
  onCreate,
  onCancel,
  onDirty,
  onExample,
}: {
  audience: AppAudience;
  initial: AppTemplate;
  busy: boolean;
  onCreate: (draft: AppDraft, preview: boolean) => void;
  onDirty: (value: boolean) => void;
  onExample?: (template: AppTemplate) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const choices = templates[audience];
  const [template, setTemplate] = useState(initial);
  const first =
    template === "blank" ? { title: "", brief: "" } : example(t, template);
  const [title, setTitle] = useState(first.title);
  const [brief, setBrief] = useState(first.brief);
  const [publicIntro, setPublicIntro] = useState("");
  const valid = Boolean(title.trim() && brief.trim());
  const dirty = title !== first.title || brief !== first.brief || !!publicIntro;
  const preset = template !== "blank";
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [onDirty, dirty]);
  function nextExample() {
    if (dirty && !window.confirm(t("workspaceApps.discard"))) return;
    const next = choices[(choices.indexOf(template) + 1) % choices.length];
    if (onExample) {
      onExample(next);
      return;
    }
    const value = example(t, next);
    setTemplate(next);
    setTitle(value.title);
    setBrief(value.brief);
    setPublicIntro("");
  }
  function create(preview: boolean) {
    if (busy || !valid) return;
    const input = {
      title: title.trim(),
      brief: brief.trim(),
      template,
      audience,
    };
    onCreate(
      {
        ...input,
        html: starterHtml(
          { ...input, publicIntro },
          t,
          i18n.resolvedLanguage || i18n.language,
        ),
      },
      preview,
    );
  }
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        create(preset);
      }}
    >
      <p>{t(preset ? "workspaceApps.tryHint" : "workspaceApps.createHint")}</p>
      {audience === "external" && (
        <p className={styles.notice}>{t("workspaceApps.externalHint")}</p>
      )}
      <label>
        {t("workspaceApps.name")}
        <input
          type="text"
          autoFocus={!preset}
          maxLength={60}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("workspaceApps.nameHint")}
        />
      </label>
      {template === "showcase" && (
        <label>
          {t("workspaceApps.publicIntro")}
          <textarea
            rows={3}
            maxLength={2000}
            value={publicIntro}
            placeholder={t("workspaceApps.publicIntroHint")}
            onChange={(e) => setPublicIntro(e.target.value)}
          />
        </label>
      )}
      <div className={styles.labelRow}>
        <label htmlFor="workspace-app-brief">
          {t("workspaceApps.requirement")}
        </label>
        <button
          className={styles.link}
          type="button"
          disabled={busy}
          onClick={nextExample}
        >
          {template === "blank" ? (
            <Lightbulb size={14} />
          ) : (
            <RefreshCw size={13} />
          )}
          {t(
            template === "blank"
              ? "workspaceApps.example"
              : "workspaceApps.another",
          )}
        </button>
      </div>
      <textarea
        id="workspace-app-brief"
        maxLength={4000}
        required
        rows={6}
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        placeholder={t("workspaceApps.briefHint")}
      />
      <div className={styles.footer}>
        <button
          className={styles.secondary}
          disabled={busy}
          type="button"
          onClick={onCancel}
        >
          {t("workspaceApps.cancel")}
        </button>
        {preset && (
          <button
            type="button"
            className={styles.secondary}
            disabled={busy || !valid}
            onClick={() => create(false)}
          >
            {t("workspaceApps.customize")}
          </button>
        )}
        <button
          className={styles.primary}
          type="submit"
          disabled={busy || !valid}
        >
          {t(preset ? "workspaceApps.createTrial" : "workspaceApps.next")}
        </button>
      </div>
    </form>
  );
}

export function AppSettingsForm({
  catalog,
  busy,
  onSave,
  onReset,
}: {
  catalog: AppCatalog;
  busy: boolean;
  onSave: (settings: AppSettings) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const [who, setWho] = useState(catalog.settings.who_creates);
  const [defaults, setDefaults] = useState(catalog.settings.defaults);
  const eligible = catalog.apps.filter(
    (item) => item.audience === "internal" && item.version && !item.paused,
  );
  return (
    <div className={styles.form}>
      {catalog.admin && (
        <>
          <fieldset>
            <legend>{t("workspaceApps.whoCreates")}</legend>
            {(["members", "admins"] as const).map((value) => (
              <label key={value} className={styles.choice}>
                <input
                  type="radio"
                  name="who-creates"
                  checked={who === value}
                  onChange={() => setWho(value)}
                />
                {t(`workspaceApps.${value}`)}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>{t("workspaceApps.defaults")}</legend>
            <p>{t("workspaceApps.defaultHint")}</p>
            {!eligible.length && (
              <small>{t("workspaceApps.noPublished")}</small>
            )}
            {eligible.map((item) => (
              <label className={styles.choice} key={item.id}>
                <input
                  type="checkbox"
                  checked={defaults.includes(item.id)}
                  onChange={(e) =>
                    setDefaults(
                      e.target.checked
                        ? [...defaults, item.id]
                        : defaults.filter((id) => id !== item.id),
                    )
                  }
                />
                {item.title}
              </label>
            ))}
          </fieldset>
        </>
      )}
      {!catalog.admin && (
        <p>
          {t("workspaceApps.whoCreates")} · {t(`workspaceApps.${who}`)}
        </p>
      )}
      <p>
        {t(
          catalog.customized
            ? "workspaceApps.customPins"
            : "workspaceApps.usingDefaults",
        )}
      </p>
      <div className={styles.footer}>
        {catalog.customized && (
          <button
            className={styles.secondary}
            type="button"
            disabled={busy}
            onClick={onReset}
          >
            {t("workspaceApps.resetPins")}
          </button>
        )}
        {catalog.admin && (
          <button
            className={styles.primary}
            type="button"
            disabled={busy}
            onClick={() => onSave({ who_creates: who, defaults })}
          >
            {t("workspaceApps.save")}
          </button>
        )}
      </div>
    </div>
  );
}
