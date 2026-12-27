import { useTranslation } from "react-i18next";
import { Button } from "antd";
import { FolderOpen } from "lucide-react";
import type {
  LocalSessionImage,
  LocalSessionProvider,
} from "../../api/modules/localSessions";
import { publicUrl } from "../../utils/publicUrl";
import styles from "./Sessions.module.less";

export interface SessionDraftSnapshot {
  draft: string;
  images?: LocalSessionImage[];
  provider?: LocalSessionProvider;
  workspaceId?: string;
  model?: string;
  effort?: string;
}

/** Preserves unsent drafts and model/effort picks across tab and layout switches. */
export const sessionDraftStore = new Map<string, SessionDraftSnapshot>();

interface Props {
  selectedProvider: LocalSessionProvider;
  workspaceId: string;
  workspacePath: string;
  directWorkspace: boolean;
  compact: boolean;
  onOpenWorkspace: (workspaceId: string) => void;
  onSelectAppWorkspace?: () => void;
}

/**
 * Centered new-session empty state (Image 3):
 * Shows the Oteam brand mark, concise starter prompt, active workspace path,
 * and a direct workspace shortcut.
 */
export function NewSessionHero({
  selectedProvider,
  workspaceId,
  workspacePath,
  directWorkspace,
  compact,
  onOpenWorkspace,
  onSelectAppWorkspace,
}: Props) {
  const { t } = useTranslation();

  return (
    <div className={styles.newSessionHero} data-testid="new-session-hero">
      <img
        src={publicUrl("logo_mark.svg")}
        alt="Oteam"
        data-testid="new-session-brand-logo"
        className={`${styles.newSessionLogo} ${
          compact ? styles.newSessionLogoCompact : ""
        }`}
      />
      <p className={styles.newSessionLead}>
        {t("workspaceSessions.newSessionHeroLead", "输入首条消息，开始新会话")}
      </p>
      {selectedProvider === "oteam" && (
        <p className={styles.newSessionSub}>
          {t(
            "workspaceSessions.newSessionHeroOteamSub",
            "也可以直接点击发送按钮，先创建一条空白 Oteam 对话",
          )}
        </p>
      )}
      {workspacePath && (
        <div className={styles.newSessionPath}>{workspacePath}</div>
      )}
      {onSelectAppWorkspace &&
        (selectedProvider === "codex" || selectedProvider === "pi") && (
          <p className={styles.newSessionSub}>
            {t("workspaceApps.scopeHint")}
            <Button type="link" size="small" onClick={onSelectAppWorkspace}>
              {t("workspaceApps.selectScope")}
            </Button>
          </p>
        )}
      {workspaceId && (
        <div className={styles.newSessionActions}>
          <Button
            size="small"
            icon={<FolderOpen size={13} />}
            onClick={() => onOpenWorkspace(workspaceId)}
          >
            {directWorkspace
              ? t("workspaceSessions.openWorkspace", "打开工作区")
              : t("workspaceSessions.openWorkspaceList", "查看工作区列表")}
          </Button>
        </div>
      )}
    </div>
  );
}
