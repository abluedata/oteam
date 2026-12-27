import { useState, type ReactNode } from "react";
import { Popover, Tooltip } from "antd";
import { Paperclip, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import styles from "../index.module.less";
import modelStyles from "./ChatModelControls.module.less";

export function AttachmentButton({
  handoffImages,
  uploading,
  disabled,
  onFileSelect,
  menu,
}: {
  handoffImages?: boolean;
  uploading: boolean;
  disabled?: boolean;
  onFileSelect: () => void;
  menu: (close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (handoffImages !== undefined) {
    const label = t("dispatchProposal.images", "本轮图片");
    return (
      <Tooltip
        title={handoffImages ? label : t("handoffPane.imagesUnavailable")}
      >
        <span className={modelStyles.imageAction}>
          <button
            type="button"
            className={styles.secondaryBtn}
            aria-label={label}
            disabled={disabled || uploading || !handoffImages}
            onClick={onFileSelect}
          >
            <Paperclip size={16} />
          </button>
        </span>
      </Tooltip>
    );
  }
  const label = t("upload.tooltip", "Upload");
  return (
    <Popover
      trigger="click"
      placement="topLeft"
      open={open}
      onOpenChange={setOpen}
      overlayClassName={styles.skillPickerPopover}
      content={menu(() => setOpen(false))}
    >
      <Tooltip title={label} mouseEnterDelay={0.4}>
        <button
          className={styles.secondaryBtn}
          type="button"
          disabled={uploading}
          aria-label={label}
          aria-haspopup="menu"
        >
          <Paperclip size={16} />
        </button>
      </Tooltip>
    </Popover>
  );
}

export function HandoffScopeButton() {
  const { t } = useTranslation();
  return (
    <Popover
      trigger="click"
      placement="topLeft"
      content={
        <div className={modelStyles.details}>{t("handoffPane.scope")}</div>
      }
    >
      <button
        type="button"
        className={styles.secondaryBtn}
        aria-label={t("dispatchProposal.permissions", "权限")}
      >
        <ShieldCheck size={16} aria-hidden />
      </button>
    </Popover>
  );
}
