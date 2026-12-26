import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Checkbox, Empty, Input, Spin, Tag } from "antd";
import { FolderGit2, RefreshCw, RotateCcw, Search } from "lucide-react";
import {
  localSessionsApi,
  type LocalSessionInitOptions,
} from "../../api/modules/localSessions";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";

interface Props {
  isModal?: boolean;
  onCompleted: () => void;
  onCancel?: () => void;
}

export function SessionInitPanel({
  isModal = false,
  onCompleted,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [options, setOptions] = useState<LocalSessionInitOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = useState<string[]>(
    [],
  );

  const fetchOptions = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await localSessionsApi.getInitOptions();
      setOptions(data);
      setSelectedWorkspaceIds(
        data.initialized ? data.selected_workspace_ids : [],
      );
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          tRef.current(
            "workspaceSessions.initLoadFailed",
            "未能扫描工作区会话选项",
          ),
          tRef.current,
        ),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOptions();
  }, [fetchOptions]);

  const filteredWorkspaces = useMemo(() => {
    const list = options?.workspaces ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (w) =>
        w.workspace_name.toLowerCase().includes(q) ||
        w.workspace_path.toLowerCase().includes(q) ||
        (w.branch ?? "").toLowerCase().includes(q),
    );
  }, [options?.workspaces, search]);

  const selectedSet = useMemo(
    () => new Set(selectedWorkspaceIds),
    [selectedWorkspaceIds],
  );

  const toggleWorkspace = (workspaceId: string) => {
    setSelectedWorkspaceIds((prev) =>
      prev.includes(workspaceId)
        ? prev.filter((id) => id !== workspaceId)
        : [...prev, workspaceId],
    );
  };

  const selectAllVisible = () => {
    const next = new Set(selectedWorkspaceIds);
    for (const w of filteredWorkspaces) next.add(w.workspace_id);
    setSelectedWorkspaceIds([...next]);
  };

  const selectWithSessions = () => {
    const ids = (options?.workspaces ?? [])
      .filter((w) => w.session_count > 0)
      .map((w) => w.workspace_id);
    setSelectedWorkspaceIds(ids);
  };

  const handleConfirm = async () => {
    setSaving(true);
    try {
      await localSessionsApi.saveInit({
        providers: [],
        workspace_ids: selectedWorkspaceIds,
      });
      message.success(t("workspaceSessions.initSaved", "已保存会话加载范围"));
      onCompleted();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("workspaceSessions.initSaveFailed", "保存初始化配置失败"),
          t,
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      await localSessionsApi.saveInit({ reset: true });
      message.info(
        t("workspaceSessions.initResetDone", "已重置为未初始化状态"),
      );
      onCompleted();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("workspaceSessions.initResetFailed", "重置失败"),
          t,
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const totalWorkspaces = options?.workspaces.length ?? 0;

  return (
    <div
      data-testid="session-init-panel"
      style={{
        width: "100%",
        maxWidth: isModal ? "100%" : 720,
        margin: isModal ? 0 : "36px auto",
        padding: isModal ? "4px 0" : "24px 28px",
        borderRadius: isModal ? 0 : 12,
        border: isModal ? "none" : "1px solid var(--mira-border, #e5e7eb)",
        background: isModal ? "transparent" : "var(--mira-surface, #ffffff)",
        display: "flex",
        flexDirection: "column",
        gap: 14,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
            {t("workspaceSessions.initTitle", "选择要加载的工作区会话")}
          </h3>
          <p
            style={{
              margin: "4px 0 0",
              fontSize: 13,
              color: "var(--mira-text-muted, #6b7280)",
            }}
          >
            {t(
              "workspaceSessions.initDescWithAuthorization",
              "请勾选需要加载的项目目录。确认后将加载所选目录的会话，并自动将目录添加为可浏览的工作区，点击工作区即可查看文件和 Git 改动。同时允许 Codex 在这些目录中创建和继续会话，使用 Pi 时允许它修改目录内的文件。取消选择或重置后，后续会话不再自动授权，可随时在侧边栏调整。",
            )}
          </p>
        </div>
        <Button
          size="small"
          icon={<RefreshCw size={13} />}
          loading={loading}
          onClick={() => void fetchOptions()}
        >
          {t("common.refresh", "刷新")}
        </Button>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button size="small" onClick={() => void fetchOptions()}>
              {t("common.retry", "重试")}
            </Button>
          }
        />
      ) : null}

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Input
          size="small"
          allowClear
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          prefix={<Search size={13} />}
          placeholder={t(
            "workspaceSessions.initSearchPlaceholder",
            "搜索工作区名称、路径或分支...",
          )}
          style={{ width: 260 }}
        />
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <Button size="small" onClick={selectWithSessions} disabled={loading}>
            {t("workspaceSessions.initSelectNonEmpty", "仅选有会话的")}
          </Button>
          <Button size="small" onClick={selectAllVisible} disabled={loading}>
            {t("workspaceSessions.initSelectAll", "全选")}
          </Button>
          <Button
            size="small"
            onClick={() => setSelectedWorkspaceIds([])}
            disabled={loading || selectedWorkspaceIds.length === 0}
          >
            {t("workspaceSessions.initClearAll", "清空")}
          </Button>
        </div>
      </div>

      <div
        style={{
          maxHeight: isModal ? 340 : 380,
          overflowY: "auto",
          border: "1px solid var(--mira-border, #e5e7eb)",
          borderRadius: 8,
          padding: 8,
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        {loading ? (
          <div style={{ padding: 36, textAlign: "center" }}>
            <Spin />
          </div>
        ) : filteredWorkspaces.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              totalWorkspaces === 0
                ? t("workspaceSessions.initNoWorkspaces", "未扫描到可用工作区")
                : t("workspaceSessions.initNoMatches", "没有匹配的工作区")
            }
          />
        ) : (
          filteredWorkspaces.map((ws) => {
            const checked = selectedSet.has(ws.workspace_id);
            return (
              <label
                key={ws.workspace_id}
                data-testid={`init-workspace-item-${ws.workspace_id}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  padding: "8px 10px",
                  borderRadius: 6,
                  cursor: "pointer",
                  border: checked
                    ? "1px solid var(--ant-color-primary, #1677ff)"
                    : "1px solid transparent",
                  background: checked
                    ? "rgba(22, 119, 255, 0.06)"
                    : "transparent",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    minWidth: 0,
                  }}
                >
                  <Checkbox
                    checked={checked}
                    onChange={() => toggleWorkspace(ws.workspace_id)}
                  />
                  <FolderGit2
                    size={15}
                    style={{ flexShrink: 0, opacity: 0.7 }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 13,
                        fontWeight: 500,
                      }}
                    >
                      <span>{ws.workspace_name}</span>
                      {ws.branch ? <Tag>{ws.branch}</Tag> : null}
                      {ws.is_worktree ? <Tag color="blue">worktree</Tag> : null}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--mira-text-muted, #6b7280)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {ws.workspace_path}
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexShrink: 0,
                  }}
                >
                  <Tag color={ws.session_count > 0 ? "processing" : "default"}>
                    {t("workspaceSessions.initSessionCount", {
                      count: ws.session_count,
                      defaultValue: `${ws.session_count} 个会话`,
                    })}
                  </Tag>
                </div>
              </label>
            );
          })
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingTop: 4,
        }}
      >
        <span
          style={{
            fontSize: 12,
            color: "var(--mira-text-muted, #6b7280)",
          }}
        >
          {t("workspaceSessions.initSelectedSummary", {
            selected: selectedWorkspaceIds.length,
            total: totalWorkspaces,
            defaultValue: `已选 ${selectedWorkspaceIds.length} / ${totalWorkspaces} 个工作区`,
          })}
        </span>
        <div style={{ display: "flex", gap: 8 }}>
          {options?.initialized ? (
            <Button
              data-testid="session-init-reset-btn"
              icon={<RotateCcw size={13} />}
              disabled={saving}
              onClick={() => void handleReset()}
            >
              {t("workspaceSessions.initReset", "重置初始化")}
            </Button>
          ) : null}
          {isModal && onCancel ? (
            <Button onClick={onCancel} disabled={saving}>
              {t("common.cancel", "取消")}
            </Button>
          ) : null}
          <Button
            type="primary"
            data-testid="session-init-confirm-btn"
            loading={saving}
            disabled={loading}
            onClick={() => void handleConfirm()}
          >
            {t("workspaceSessions.initConfirm", "确认加载所选工作区")}
          </Button>
        </div>
      </div>
    </div>
  );
}
