import { Tag } from "antd";
import { useTranslation } from "react-i18next";
import type { BackupFileItem } from "../../../api/modules/backup";
import styles from "./index.module.less";

export function BackupContentsTags({ row }: { row: BackupFileItem }) {
  const { t } = useTranslation();
  return (
    <div className={styles.contentTags}>
      {row.includes_config ? <Tag>{t("backup.tagConfig")}</Tag> : null}
      {row.includes_workspaces ? <Tag>{t("backup.tagWorkspaces")}</Tag> : null}
      {row.app_drafts ? (
        <Tag>{t("backup.tagDrafts", { count: row.app_drafts })}</Tag>
      ) : null}
      {row.app_drafts_skipped ? (
        <Tag color="warning">
          {t("backup.unreadableDrafts", { count: row.app_drafts_skipped })}
        </Tag>
      ) : null}
      {row.includes_skill_packages ? (
        <Tag>{t("backup.tagSkillPackages")}</Tag>
      ) : null}
      {row.includes_plugins ? <Tag>{t("backup.tagPlugins")}</Tag> : null}
      {row.includes_knowledge ? <Tag>{t("backup.tagKnowledge")}</Tag> : null}
      {row.includes_chats ? <Tag>{t("backup.tagChatsYes")}</Tag> : null}
    </div>
  );
}

export function DraftRestoreNote({ row }: { row: BackupFileItem | null }) {
  const { t } = useTranslation();
  if (!row) return null;
  return (
    <>
      {row.app_drafts ? (
        <p className={styles.restoreNote}>
          {t("backup.restoreDrafts", { count: row.app_drafts })}
        </p>
      ) : row.includes_workspaces ? (
        <p className={styles.restoreNote}>{t("backup.noDrafts")}</p>
      ) : null}
      {row.app_drafts_skipped ? (
        <p className={styles.restoreNote}>
          {t("backup.unreadableDrafts", { count: row.app_drafts_skipped })}
        </p>
      ) : null}
    </>
  );
}
