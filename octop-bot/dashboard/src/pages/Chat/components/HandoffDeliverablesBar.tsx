import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Copy,
  FolderClosed,
  Package,
  X,
} from "lucide-react";
import { message as antMessage } from "@/utils/antdMessage";
import type { TaskDeliverablesSummary } from "../utils/miraTaskHelpers";
import styles from "./HandoffDeliverablesBar.module.less";

export function HandoffDeliverablesBar({
  deliverables,
  deliverableKey,
  round,
  onOpenFullDelivery,
}: {
  deliverables: TaskDeliverablesSummary;
  deliverableKey: string;
  round: number;
  onOpenFullDelivery: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [dismissedKey, setDismissedKey] = useState("");

  if (!deliverables.hasDeliverables || dismissedKey === deliverableKey) {
    return null;
  }

  const summary = [
    deliverables.deliveryText
      ? t("mira.deliverablesBody", "交付正文")
      : undefined,
    deliverables.mergedCount > 0
      ? t("mira.deliverablesMerged", {
          count: deliverables.mergedCount,
          defaultValue: `已合并 ${deliverables.mergedCount} 个文件`,
        })
      : undefined,
    deliverables.conflicts.length > 0
      ? t("mira.deliverablesConflicts", {
          count: deliverables.conflicts.length,
          defaultValue: `合并冲突 ${deliverables.conflicts.length} 项`,
        })
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className={styles.bar} data-testid="handoff-deliverables-bar">
      <div className={styles.head}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Package size={14} aria-hidden />
          <strong>{t("mira.deliverables", "产物")}</strong>
          <span>
            {t("mira.deliverablesRound", {
              round,
              summary,
              defaultValue: `第 ${round} 轮 · ${summary}`,
            })}
          </span>
          {open ? (
            <ChevronDown size={14} aria-hidden />
          ) : (
            <ChevronUp size={14} aria-hidden />
          )}
        </button>
        <button
          type="button"
          className={styles.dismissBtn}
          aria-label={t("common.close", "关闭")}
          onClick={() => setDismissedKey(deliverableKey)}
        >
          <X size={13} />
        </button>
      </div>
      {open && (
        <div className={styles.list}>
          {deliverables.mergedMounts.map((mount) => (
            <div key={mount.workspace_id} className={styles.mount}>
              <FolderClosed size={13} aria-hidden />
              <strong>{mount.name}</strong>
              <span>
                ({t("handoffPane.writeMount", { count: mount.merged_count })})
              </span>
            </div>
          ))}
          {deliverables.deliveryText && (
            <div className={styles.excerpt}>{deliverables.deliveryText}</div>
          )}
          {deliverables.conflicts.length > 0 && (
            <div className={styles.conflict}>
              {t("handoffPane.conflicts")} ·{" "}
              {deliverables.conflicts.join(" · ")}
            </div>
          )}
          <div className={styles.actions}>
            {deliverables.deliveryText && (
              <button
                type="button"
                className={styles.copyBtn}
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(deliverables.deliveryText)
                    .then(() =>
                      antMessage.success(t("common.copied", "已复制")),
                    );
                }}
              >
                <Copy size={12} aria-hidden />
                <span>{t("handoffPane.copySummary", "复制摘要")}</span>
              </button>
            )}
            <button
              type="button"
              className={styles.fullBtn}
              onClick={onOpenFullDelivery}
            >
              <span>{t("handoffPane.fullDelivery", "查看完整交付")}</span>
              <ArrowUpRight size={13} aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
