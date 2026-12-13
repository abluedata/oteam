import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Spin, Tag, Typography } from "antd";
import { ArrowLeft } from "lucide-react";
import type {
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitFile,
  StandaloneWorkspaceGitStatus,
} from "../../api/modules/workspaces";
import GitDiffView from "../Agent/Workspace/components/GitDiffView";

interface Props {
  gitStatus: StandaloneWorkspaceGitStatus | null;
  gitLoading: boolean;
  gitError?: string;
  activeGitFile: StandaloneWorkspaceGitFile | null;
  gitDiff: StandaloneWorkspaceGitDiff | null;
  gitDiffLoading: boolean;
  gitDiffError?: string;
  onSelectGitFile: (file: StandaloneWorkspaceGitFile) => void;
  onClearActiveGitFile: () => void;
  onRefresh: () => void;
}

function statusBadge(
  status: string,
  t: (key: string, fallback: string) => string,
): { label: string; color: string } {
  switch (status) {
    case "modified":
      return {
        label: t("workspaceSessions.gitStatusModified", "修改"),
        color: "gold",
      };
    case "added":
      return {
        label: t("workspaceSessions.gitStatusAdded", "新增"),
        color: "green",
      };
    case "deleted":
      return {
        label: t("workspaceSessions.gitStatusDeleted", "删除"),
        color: "red",
      };
    case "renamed":
      return {
        label: t("workspaceSessions.gitStatusRenamed", "重命名"),
        color: "blue",
      };
    case "untracked":
      return {
        label: t("workspaceSessions.gitStatusUntracked", "未跟踪"),
        color: "cyan",
      };
    default:
      return { label: status || "•", color: "default" };
  }
}

export function SessionWorkspaceGitTab({
  gitStatus,
  gitLoading,
  gitError = "",
  activeGitFile,
  gitDiff,
  gitDiffLoading,
  gitDiffError = "",
  onSelectGitFile,
  onClearActiveGitFile,
  onRefresh,
}: Props) {
  const { t } = useTranslation();

  if (activeGitFile) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          style={{
            padding: "4px 10px",
            borderBottom: "1px solid var(--fn-border-primary)",
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexShrink: 0,
          }}
        >
          <Button
            size="small"
            type="text"
            icon={<ArrowLeft size={13} />}
            onClick={onClearActiveGitFile}
          >
            {t("workspaceSessions.backToChanges", "变更列表")}
          </Button>
          <Typography.Text
            ellipsis
            type="secondary"
            style={{ fontSize: 12, flex: 1 }}
          >
            {activeGitFile.path}
          </Typography.Text>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 8 }}>
          {gitDiffLoading ? (
            <div style={{ padding: 24, textAlign: "center" }}>
              <Spin size="small" />
            </div>
          ) : gitDiffError ? (
            <Alert
              type="error"
              showIcon
              message={gitDiffError}
              action={
                <Button
                  size="small"
                  onClick={() => onSelectGitFile(activeGitFile)}
                >
                  {t("common.retry", "重试")}
                </Button>
              }
            />
          ) : gitDiff?.binary ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t(
                "workspaceSessions.drawerBinaryHint",
                "二进制文件变更无法文本预览",
              )}
            />
          ) : (
            <GitDiffView
              diff={gitDiff?.diff ?? ""}
              truncated={gitDiff?.truncated}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
        padding: "4px 8px 12px",
      }}
    >
      {gitLoading && !gitStatus ? (
        <div style={{ padding: 20, textAlign: "center" }}>
          <Spin size="small" />
        </div>
      ) : gitError && !gitStatus ? (
        <Alert
          type="error"
          showIcon
          message={gitError}
          action={
            <Button size="small" onClick={onRefresh}>
              {t("common.retry", "重试")}
            </Button>
          }
        />
      ) : !gitStatus?.is_repo ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t(
            "workspaceSessions.drawerNotGitRepo",
            "当前目录不是 Git 仓库",
          )}
        />
      ) : gitStatus.files.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t(
            "workspaceSessions.drawerCleanRepo",
            "暂无未提交的改动",
          )}
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {gitStatus.files.map((file) => {
            const badge = statusBadge(file.status, t);
            return (
              <button
                key={`${file.staged ? "s" : "w"}:${file.path}`}
                type="button"
                data-testid={`companion-git-file-${file.path}`}
                onClick={() => onSelectGitFile(file)}
                style={{
                  width: "100%",
                  border: "none",
                  background: "transparent",
                  padding: "6px 8px",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  cursor: "pointer",
                  color: "inherit",
                  textAlign: "left",
                  borderRadius: 6,
                }}
              >
                <Tag
                  color={badge.color}
                  style={{
                    marginInlineEnd: 0,
                    fontSize: 10.5,
                    lineHeight: "16px",
                    paddingInline: 5,
                    flexShrink: 0,
                  }}
                >
                  {badge.label}
                </Tag>
                {file.staged && (
                  <Tag
                    style={{
                      marginInlineEnd: 0,
                      fontSize: 10,
                      lineHeight: "16px",
                      paddingInline: 4,
                      flexShrink: 0,
                    }}
                  >
                    {t("workspaceSessions.gitStaged", "已暂存")}
                  </Tag>
                )}
                <Typography.Text
                  ellipsis
                  style={{ flex: 1, minWidth: 0, fontSize: 12.5 }}
                >
                  {file.path}
                </Typography.Text>
                {(file.added !== null || file.removed !== null) && (
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 11, flexShrink: 0 }}
                  >
                    {file.added ? `+${file.added}` : ""}
                    {file.removed ? ` -${file.removed}` : ""}
                  </Typography.Text>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
