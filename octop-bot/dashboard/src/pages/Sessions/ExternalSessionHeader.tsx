import { useTranslation } from "react-i18next";
import { Badge, Button, Tooltip, Typography } from "antd";
import { ArrowLeft, Columns2, FolderOpen, OctagonX, X } from "lucide-react";

interface Props {
  mode: "new" | "session";
  title: string;
  workspaceId: string;
  workspaceName: string;
  directWorkspace: boolean;
  isRunning: boolean;
  showCancel: boolean;
  cancelling: boolean;
  narrow: boolean;
  paneCount: number;
  isActivePane: boolean;
  isLastPane: boolean;
  canSplit: boolean;
  onBack: () => void;
  onCancel: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onSplitNew?: () => void;
  onClosePane?: () => void;
}

export function ExternalSessionHeader({
  mode,
  title,
  workspaceId,
  workspaceName,
  directWorkspace,
  isRunning,
  showCancel,
  cancelling,
  narrow,
  paneCount,
  isActivePane,
  isLastPane,
  canSplit,
  onBack,
  onCancel,
  onOpenWorkspace,
  onSplitNew,
  onClosePane,
}: Props) {
  const { t } = useTranslation();
  const isSplit = paneCount > 1;
  const openWsLabel = directWorkspace
    ? t("workspaceSessions.openWorkspace", "打开工作区")
    : t("workspaceSessions.openWorkspaceList", "查看工作区列表");

  return (
    <header
      data-testid="session-pane-header"
      style={{
        padding: "7px 14px",
        paddingInlineEnd: isLastPane
          ? "max(14px, var(--window-controls-inset-end, 0px))"
          : "14px",
        borderBottom: "1px solid var(--fn-border-primary)",
        borderTop: isSplit
          ? isActivePane
            ? "2px solid var(--fn-color-brand)"
            : "2px solid transparent"
          : undefined,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        flexWrap: "nowrap",
        flexShrink: 0,
        minHeight: 40,
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          minWidth: 0,
          flex: 1,
          display: "flex",
          alignItems: "center",
          gap: 6,
          overflow: "hidden",
        }}
      >
        {narrow && (
          <Button
            size="small"
            type="text"
            icon={<ArrowLeft size={14} />}
            onClick={onBack}
            style={{ flexShrink: 0 }}
          >
            {t("workspaceSessions.backToList", "返回会话")}
          </Button>
        )}
        {workspaceName && (
          <>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, flexShrink: 0 }}
            >
              {workspaceName}
            </Typography.Text>
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12, opacity: 0.45, flexShrink: 0 }}
            >
              |
            </Typography.Text>
          </>
        )}
        <Typography.Text
          strong
          ellipsis
          style={{ fontSize: 13.5, minWidth: 0, flex: 1 }}
        >
          {mode === "new"
            ? t("workspaceSessions.newSession", "新建会话")
            : title || t("workspaceSessions.untitledSession", "未命名会话")}
        </Typography.Text>
        {isRunning && <Badge status="processing" style={{ flexShrink: 0 }} />}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 4,
          flexShrink: 0,
        }}
      >
        {showCancel && (
          <Tooltip title={t("workspaceSessions.cancelTurn", "中断本次输出")}>
            <Button
              size="small"
              icon={<OctagonX size={13} />}
              loading={cancelling}
              aria-label={t("workspaceSessions.cancelTurn", "中断本次输出")}
              onClick={onCancel}
            >
              {!isSplit && t("workspaceSessions.cancelTurn", "中断本次输出")}
            </Button>
          </Tooltip>
        )}
        {workspaceId && (
          <Tooltip title={openWsLabel}>
            <Button
              size="small"
              type={isSplit ? "text" : "default"}
              icon={<FolderOpen size={13} />}
              aria-label={openWsLabel}
              onClick={() => onOpenWorkspace(workspaceId)}
            >
              {!isSplit && openWsLabel}
            </Button>
          </Tooltip>
        )}
        {!narrow && canSplit && onSplitNew && (
          <Tooltip
            title={t("workspaceSessions.splitNewPane", "在右侧分屏新建会话")}
          >
            <Button
              size="small"
              type="text"
              icon={<Columns2 size={13} />}
              data-testid="pane-split-new-btn"
              aria-label={t(
                "workspaceSessions.splitNewPane",
                "在右侧分屏新建会话",
              )}
              onClick={onSplitNew}
            />
          </Tooltip>
        )}
        {isSplit && onClosePane && (
          <Tooltip title={t("workspaceSessions.closePane", "关闭分屏")}>
            <Button
              size="small"
              type="text"
              icon={<X size={13} />}
              data-testid="pane-close-btn"
              aria-label={t("workspaceSessions.closePane", "关闭分屏")}
              onClick={onClosePane}
            />
          </Tooltip>
        )}
      </div>
    </header>
  );
}
