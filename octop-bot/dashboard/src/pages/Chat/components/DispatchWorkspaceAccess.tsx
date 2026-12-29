import { Checkbox, Tag } from "antd";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  taskAccess,
  type DispatchProposalWorkspace,
  type WorkspaceMountMode,
} from "../utils/dispatchProposal";
import styles from "./DispatchProposalCard.module.less";

function statusTag(
  ws: DispatchProposalWorkspace,
  t: ReturnType<typeof useTranslation>["t"],
) {
  const [color, label] = taskAccess(ws)
    ? ["blue", t("dispatchProposal.taskOnly", "仅本次任务")]
    : {
        authorized: ["green", t("dispatchProposal.authorized", "已长期授权")],
        needs_grant: ["gold", t("dispatchProposal.needsGrant", "待授权")],
        unregistered: ["blue", t("dispatchProposal.unregistered", "待登记")],
        invalid: ["red", t("dispatchProposal.invalid", "目录无效")],
      }[ws.status];
  return (
    <Tag color={color} style={{ margin: 0, borderRadius: 999, fontSize: 11 }}>
      {label}
    </Tag>
  );
}

export function DispatchWorkspaceAccess({
  items,
  disabled,
  modes,
  setModes,
}: {
  items: DispatchProposalWorkspace[];
  disabled: boolean;
  modes: Record<string, WorkspaceMountMode>;
  setModes: React.Dispatch<
    React.SetStateAction<Record<string, WorkspaceMountMode>>
  >;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <div className={styles.section}>
      <span className={styles.sectionLabel}>
        {t("dispatchProposal.workspaces", "本次任务的工作区")}
      </span>
      <div className={styles.wsList}>
        {items.map((ws, idx) => {
          const id = ws.workspace_id;
          const checked = Boolean(modes[id]);
          return (
            <div
              className={styles.wsRow}
              data-checked={checked ? "true" : undefined}
              key={`${ws.alias}-${idx}`}
            >
              <div className={styles.wsMain}>
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = { ...modes };
                    if (e.target.checked) next[id] = "read";
                    else delete next[id];
                    setModes(next);
                  }}
                  aria-label={ws.name || ws.location}
                />
                <div className={styles.wsMeta}>
                  <div className={styles.wsNameRow}>
                    <strong>{ws.name || ws.alias}</strong>
                    {items.length > 1 && ws.alias && ws.alias !== ws.name && (
                      <span className={styles.wsAlias}>{ws.alias}/</span>
                    )}
                    {statusTag(ws, t)}
                  </div>
                  <span
                    className={styles.wsPath}
                    title={ws.location || ws.display_path}
                  >
                    {ws.location || ws.display_path}
                  </span>
                  {ws.warning === "parent_directory" && (
                    <span className={styles.wsWarning}>
                      <AlertTriangle size={12} aria-hidden />
                      {t(
                        "dispatchProposal.parentWarning",
                        "该目录包含其他工作区。请核对范围，尽量选择具体项目。",
                      )}
                    </span>
                  )}
                </div>
              </div>
              {ws.status !== "invalid" && (
                <div
                  className={styles.wsControls}
                  role="radiogroup"
                  aria-label={`${ws.name || ws.alias} ${t(
                    "dispatchProposal.permissions",
                    "权限",
                  )}`}
                >
                  {(["read", "write"] as const).map((modeVal) => {
                    const active = (modes[id] ?? "read") === modeVal;
                    return (
                      <button
                        key={modeVal}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={
                          disabled ||
                          !modes[id] ||
                          (modeVal === "write" && ws.mode !== "write")
                        }
                        className={`${styles.modeBtn} ${
                          active
                            ? modeVal === "write"
                              ? styles.modeBtnActiveWrite
                              : styles.modeBtnActiveRead
                            : ""
                        }`}
                        onClick={() =>
                          setModes((prev) => ({ ...prev, [id]: modeVal }))
                        }
                      >
                        {modeVal === "write"
                          ? t("dispatchProposal.modeWrite", "可写")
                          : t("dispatchProposal.modeRead", "只读")}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
