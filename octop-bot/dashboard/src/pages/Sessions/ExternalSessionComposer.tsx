import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Select, Space, Typography } from "antd";
import { FolderOpen, Gauge, GitBranch, Send } from "lucide-react";
import type {
  LocalSessionEngineInfo,
  LocalSessionProvider,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import {
  cleanModelName,
  providerDisplayLabel,
  ProviderIcon,
} from "./SessionProviderBadge";

interface Props {
  mode: "new" | "session";
  compact?: boolean;
  draft: string;
  sending: boolean;
  turnActive: boolean;
  canCreate: boolean;
  engines: LocalSessionEngineInfo[];
  workspaces: LocalSessionWorkspaceGroup[];
  activeProvider: LocalSessionProvider;
  activeProviderLabel?: string;
  activeEngineInfo: LocalSessionEngineInfo | null;
  selectedProvider: LocalSessionProvider;
  selectedWorkspaceId: string;
  selectedModel: string;
  selectedEffort: string;
  headerWorkspaceId: string;
  headerWorkspaceName: string;
  headerBranch: string | null;
  onDraftChange: (value: string) => void;
  onProviderChange: (provider: LocalSessionProvider) => void;
  onWorkspaceChange: (workspaceId: string) => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onSubmit: () => void;
}

export function ExternalSessionComposer({
  mode,
  compact = false,
  draft,
  sending,
  turnActive,
  canCreate,
  engines,
  workspaces,
  activeProvider,
  activeProviderLabel,
  activeEngineInfo,
  selectedProvider,
  selectedWorkspaceId,
  selectedModel,
  selectedEffort,
  headerWorkspaceId,
  headerWorkspaceName,
  headerBranch,
  onDraftChange,
  onProviderChange,
  onWorkspaceChange,
  onModelChange,
  onEffortChange,
  onOpenWorkspace,
  onSubmit,
}: Props) {
  const { t } = useTranslation();

  const resolvedProviderLabel = providerDisplayLabel(
    activeProvider,
    activeProviderLabel || activeEngineInfo?.label,
  );

  const modelOptions = useMemo(() => {
    const items: string[] = [];
    for (const raw of activeEngineInfo?.models ?? []) {
      const clean = cleanModelName(raw);
      if (clean && !items.includes(clean)) items.push(clean);
    }
    const current = cleanModelName(selectedModel);
    if (current && !items.includes(current)) {
      items.unshift(current);
    }
    return items;
  }, [activeEngineInfo?.models, selectedModel]);

  const effortOptions = useMemo(() => {
    const items = [...(activeEngineInfo?.efforts ?? [])];
    const current = selectedEffort.trim();
    if (current && !items.includes(current)) {
      items.unshift(current);
    }
    return items;
  }, [activeEngineInfo?.efforts, selectedEffort]);

  const cleanSelectedModel = cleanModelName(selectedModel);

  return (
    <div
      style={{
        padding: compact ? "10px 12px" : "12px 18px",
        borderTop: "1px solid var(--fn-border-primary)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        flexShrink: 0,
      }}
    >
      <Input.TextArea
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        autoSize={{ minRows: 2, maxRows: 6 }}
        placeholder={
          mode === "new"
            ? selectedProvider === "oteam"
              ? t(
                  "workspaceSessions.newOteamPlaceholder",
                  "输入第一句话开始新会话，或直接点右侧按钮先创建空白对话",
                )
              : t(
                  "workspaceSessions.newSessionPlaceholder",
                  "输入要开始的新会话内容（Enter 发送，Shift+Enter 换行）",
                )
            : t(
                "workspaceSessions.continuePlaceholder",
                "继续在这个会话里追问（Enter 发送，Shift+Enter 换行）",
              )
        }
        onPressEnter={(e) => {
          if (!e.shiftKey) {
            e.preventDefault();
            if (!sending && !turnActive) onSubmit();
          }
        }}
      />

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Space size={6} wrap align="center" style={{ flex: 1, minWidth: 0 }}>
          {mode === "new" ? (
            <>
              <Select
                size="small"
                style={{ minWidth: compact ? 112 : 140 }}
                aria-label={t("workspaceSessions.createEngineLabel", "智能体")}
                value={selectedProvider}
                onChange={(val) =>
                  onProviderChange(val as LocalSessionProvider)
                }
                options={engines.map((eng) => ({
                  value: eng.provider,
                  disabled: !eng.available || !eng.can_create,
                  label: (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <ProviderIcon provider={eng.provider} size={13} />
                      <span>
                        {eng.available
                          ? eng.label
                          : `${eng.label}（${t(
                              "workspaceSessions.engineUnavailable",
                              "未检测到",
                            )}）`}
                      </span>
                    </span>
                  ),
                }))}
              />
              {modelOptions.length > 0 && (
                <Select
                  size="small"
                  allowClear
                  style={{
                    minWidth: compact ? 106 : 140,
                    maxWidth: compact ? 168 : 220,
                  }}
                  aria-label={t("workspaceSessions.modelDefault", "默认模型")}
                  placeholder={t("workspaceSessions.modelDefault", "默认模型")}
                  value={cleanSelectedModel || undefined}
                  onChange={(val) => onModelChange(val ?? "")}
                  options={modelOptions.map((m) => ({
                    value: m,
                    label: m,
                  }))}
                />
              )}
            </>
          ) : (
            <span
              data-testid="composer-provider-identity"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
              }}
            >
              <ProviderIcon provider={activeProvider} size={13} />
              <Typography.Text
                style={{ fontSize: 12, fontWeight: 500, flexShrink: 0 }}
              >
                {resolvedProviderLabel}
              </Typography.Text>
              {modelOptions.length > 0 ? (
                <Select
                  size="small"
                  allowClear
                  style={{
                    minWidth: compact ? 104 : 140,
                    maxWidth: compact ? 164 : 220,
                  }}
                  aria-label={t("workspaceSessions.modelDefault", "默认模型")}
                  placeholder={t("workspaceSessions.modelDefault", "默认模型")}
                  value={cleanSelectedModel || undefined}
                  onChange={(val) => onModelChange(val ?? "")}
                  options={modelOptions.map((m) => ({
                    value: m,
                    label: m,
                  }))}
                />
              ) : cleanSelectedModel ? (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  · {cleanSelectedModel}
                </Typography.Text>
              ) : null}
            </span>
          )}

          {effortOptions.length > 0 && (
            <Select
              size="small"
              allowClear
              prefix={<Gauge size={12} />}
              style={{ minWidth: compact ? 76 : 96 }}
              aria-label={t("workspaceSessions.effortDefault", "默认强度")}
              placeholder={t("workspaceSessions.effortDefault", "默认强度")}
              value={selectedEffort || undefined}
              onChange={(val) => onEffortChange(val ?? "")}
              options={effortOptions.map((ef) => ({
                value: ef,
                label: ef,
              }))}
            />
          )}

          {mode === "new" && (
            <Select
              size="small"
              style={{
                minWidth: compact ? 120 : 156,
                maxWidth: compact ? 180 : 240,
              }}
              aria-label={t("workspaceSessions.createWorkspaceLabel", "工作区")}
              value={selectedWorkspaceId}
              onChange={onWorkspaceChange}
              options={workspaces.map((ws) => ({
                value: ws.workspace_id,
                label: ws.branch
                  ? `${ws.workspace_name} · ${ws.branch}`
                  : ws.workspace_name,
              }))}
            />
          )}
        </Space>

        <Button
          type="primary"
          size="small"
          icon={<Send size={13} />}
          loading={sending}
          disabled={
            turnActive ||
            (mode === "new" && !canCreate) ||
            (!draft.trim() && !(mode === "new" && selectedProvider === "oteam"))
          }
          data-testid="local-session-send-btn"
          aria-label={t("common.send", "发送")}
          style={{ flexShrink: 0 }}
          onClick={onSubmit}
        >
          {mode === "new"
            ? draft.trim()
              ? t("workspaceSessions.startSession", "发送并开始")
              : t("workspaceSessions.createEmptySession", "创建会话")
            : !compact && t("common.send", "发送")}
        </Button>
      </div>

      {mode === "session" && headerWorkspaceName && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            marginTop: -2,
          }}
        >
          <Button
            size="small"
            type="text"
            style={{
              paddingInline: 4,
              height: 22,
              fontSize: 12,
              color: "var(--fn-text-secondary)",
            }}
            icon={
              headerBranch ? <GitBranch size={12} /> : <FolderOpen size={12} />
            }
            onClick={() => onOpenWorkspace(headerWorkspaceId)}
          >
            {headerBranch
              ? `${headerWorkspaceName} · ${headerBranch}`
              : headerWorkspaceName}
          </Button>
        </div>
      )}
    </div>
  );
}
