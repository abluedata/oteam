import { Button, Popconfirm, Tooltip } from "antd";
import { Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isMacPlatform } from "../../utils/railShortcuts";
import styles from "./stage.module.less";

export default function WorkspaceSaveActions({
  dirty,
  saving,
  save,
  discard,
}: {
  dirty: boolean;
  saving: boolean;
  save: () => void;
  discard: () => void;
}) {
  const { t } = useTranslation();
  const shortcut = isMacPlatform() ? "⌘S" : "Ctrl+S";
  return (
    <>
      <Button
        size="small"
        type="text"
        className={styles.saveButton}
        aria-label={t("common.save")}
        aria-keyshortcuts="Control+S Meta+S"
        title={t("common.save") + " (" + shortcut + ")"}
        disabled={!dirty || saving}
        loading={saving}
        onClick={save}
      >
        {dirty && !saving && <i className={styles.dirtyDot} aria-hidden />}
        {t("common.save")}
        <kbd>{shortcut}</kbd>
      </Button>
      {dirty && (
        <Popconfirm
          title={t("workspace.discardEdits")}
          onConfirm={discard}
          okText={t("workspace.discardDraft")}
          cancelText={t("common.cancel")}
        >
          <Tooltip title={t("workspace.discardDraft")}>
            <button
              type="button"
              className={styles.iconBtn}
              disabled={saving}
              aria-label={t("workspace.discardDraft")}
            >
              <Undo2 size={14} />
            </button>
          </Tooltip>
        </Popconfirm>
      )}
    </>
  );
}
