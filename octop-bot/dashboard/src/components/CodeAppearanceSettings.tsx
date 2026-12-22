import { Button, Select } from "antd";
import { useTranslation } from "react-i18next";
import { useTheme } from "../context/ThemeContext";
import {
  CODE_THEME_OPTIONS,
  PALETTES,
  fontSizes,
  resolveCodeTheme,
  saveCodeThemePreference,
  saveCodeTypography,
  spacings,
  useCodeThemePreference,
  useCodeTypography,
} from "./codePreviewThemes";
import styles from "./AvatarDropdown.module.less";

export default function CodeAppearanceSettings() {
  const { t } = useTranslation();
  const { isDark } = useTheme();
  const preference = useCodeThemePreference();
  const { typography, spacing } = useCodeTypography();
  const p = PALETTES[resolveCodeTheme(preference, isDark)];
  return (
    <section className={styles.settingsSection}>
      <div className={styles.settingsSectionHead}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <h3 className={styles.settingsSectionTitle}>
            {t("account.codeAppearance")}
          </h3>
          <Button
            type="link"
            size="small"
            onClick={() => {
              saveCodeThemePreference("auto");
              saveCodeTypography(13, 1.6);
            }}
          >
            {t("account.codeReset")}
          </Button>
        </div>
        <p className={styles.settingsSectionDesc}>{t("account.codeHint")}</p>
      </div>
      <div className={styles.codeControls}>
        <div>
          {t("account.codeTheme")}
          <Select
            aria-label={t("account.codeTheme")}
            value={preference}
            onChange={saveCodeThemePreference}
            options={CODE_THEME_OPTIONS.map(({ value, label }) => ({
              value,
              label:
                value === "auto"
                  ? t("account.codeAuto")
                  : label.replace("主题：", ""),
            }))}
          />
        </div>
        <div>
          {t("account.codeSize")}
          <Select
            aria-label={t("account.codeSize")}
            value={typography.fontSize}
            onChange={(n) => saveCodeTypography(n, spacing)}
            options={fontSizes.map((value) => ({
              value,
              label: value + " px",
            }))}
          />
        </div>
        <div>
          {t("account.codeSpacing")}
          <Select
            aria-label={t("account.codeSpacing")}
            value={spacing}
            onChange={(n) => saveCodeTypography(typography.fontSize, n)}
            options={spacings.map((value) => ({ value, label: value + "×" }))}
          />
        </div>
      </div>
      <pre
        style={{
          ...typography,
          lineHeight: typography.lineHeight + "px",
          background: p.bg,
          color: p.fg,
          border: "1px solid " + p.border,
          borderRadius: 8,
          padding: 12,
          overflow: "auto",
          margin: "12px 0 0",
        }}
      >
        <span style={{ color: p.keyword }}>const</span> name ={" "}
        <span style={{ color: p.string }}>"Oteam"</span>;{"\n"}
        <span style={{ color: p.fn }}>hello</span>(name);
      </pre>
    </section>
  );
}
