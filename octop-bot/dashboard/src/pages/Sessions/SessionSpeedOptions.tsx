import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Zap } from "lucide-react";

export function SessionSpeedOptions({
  menu,
  speedMode,
  onChange,
}: {
  menu: ReactNode;
  speedMode: "standard" | "fast";
  onChange: (mode: "standard" | "fast") => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ minWidth: 210 }}>
      {menu}
      <div
        style={{
          borderTop: "1px solid var(--fn-border-subtle, rgba(0,0,0,0.06))",
          marginTop: 4,
          padding: "8px 10px 6px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
        onMouseDown={(e) => e.preventDefault()}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: 11.5,
            color: "var(--fn-text-tertiary)",
          }}
        >
          <span>{t("workspaceSessions.speedLabel", "速度")}</span>
          <span>
            {speedMode === "fast"
              ? t("workspaceSessions.speedFastDesc", "使用低思考强度")
              : t("workspaceSessions.speedStandardDesc", "使用所选或默认强度")}
          </span>
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 4,
            padding: 2,
            borderRadius: 8,
            background: "var(--fn-bg-subtle)",
          }}
        >
          <button
            type="button"
            aria-pressed={speedMode === "standard"}
            onClick={() => onChange("standard")}
            style={{
              border: "none",
              borderRadius: 6,
              padding: "4px 8px",
              fontSize: 12,
              cursor: "pointer",
              fontWeight: speedMode === "standard" ? 500 : 400,
              background:
                speedMode === "standard"
                  ? "var(--fn-bg-elevated, #fff)"
                  : "transparent",
              color:
                speedMode === "standard"
                  ? "var(--fn-text-primary)"
                  : "var(--fn-text-secondary)",
              boxShadow:
                speedMode === "standard"
                  ? "0 1px 2px rgba(0,0,0,0.06)"
                  : "none",
            }}
          >
            {t("workspaceSessions.speedStandard", "标准")}
          </button>
          <button
            type="button"
            aria-pressed={speedMode === "fast"}
            onClick={() => onChange("fast")}
            style={{
              border: "none",
              borderRadius: 6,
              padding: "4px 8px",
              fontSize: 12,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              fontWeight: speedMode === "fast" ? 500 : 400,
              background:
                speedMode === "fast"
                  ? "var(--fn-bg-elevated, #fff)"
                  : "transparent",
              color:
                speedMode === "fast"
                  ? "var(--fn-text-primary)"
                  : "var(--fn-text-secondary)",
              boxShadow:
                speedMode === "fast" ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
            }}
          >
            <Zap size={11} />
            <span>{t("workspaceSessions.speedFast", "快速")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
