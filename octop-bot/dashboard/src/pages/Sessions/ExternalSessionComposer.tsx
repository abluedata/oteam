import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input, Select, Tooltip } from "antd";
import { ArrowUp, Folder, Gauge, GitBranch, Square } from "lucide-react";
import type {
  LocalSessionEngineInfo,
  LocalSessionImage,
  LocalSessionProvider,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import {
  cleanModelName,
  providerDisplayLabel,
  ProviderIcon,
} from "./SessionProviderBadge";
import {
  SessionImagePicker,
  SessionImagePreviews,
} from "./SessionImageAttachments";
import { SessionSpeedOptions } from "./SessionSpeedOptions";
import styles from "./SessionsComposer.module.less";

interface Props {
  mode: "new" | "session";
  compact?: boolean;
  draft: string;
  images?: LocalSessionImage[];
  readingImages?: boolean;
  onImageFiles?: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  sending: boolean;
  cancelling?: boolean;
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
  changedCount?: number;
  onDraftChange: (value: string) => void;
  onProviderChange: (provider: LocalSessionProvider) => void;
  onWorkspaceChange: (workspaceId: string) => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: string) => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onOpenChangesDrawer?: () => void;
  onCancel?: () => void;
  onSubmit: () => void;
}

/**
 * Mira-inspired rounded composer card (Image 1/2/3):
 * Borderless prompt input, compact inline agent/model/effort selectors, circular
 * send/stop control, and a quiet workspace + branch bar underneath.
 */
export function ExternalSessionComposer({
  mode,
  compact = false,
  draft,
  images = [],
  readingImages = false,
  onImageFiles,
  onRemoveImage,
  sending,
  cancelling = false,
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
  changedCount = 0,
  onDraftChange,
  onProviderChange,
  onWorkspaceChange,
  onModelChange,
  onEffortChange,
  onOpenWorkspace,
  onOpenChangesDrawer,
  onCancel,
  onSubmit,
}: Props) {
  const { t } = useTranslation();
  const [speedMode, setSpeedMode] = useState<"standard" | "fast">("standard");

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
  const canSend =
    !sending &&
    !readingImages &&
    !turnActive &&
    (mode !== "new" || canCreate) &&
    (Boolean(draft.trim()) ||
      images.length > 0 ||
      (mode === "new" && selectedProvider === "oteam"));

  const sendLabel =
    mode === "new"
      ? draft.trim() || images.length
        ? t("workspaceSessions.startSession", "发送并开始")
        : t("workspaceSessions.createEmptySession", "创建空白会话")
      : t("common.send", "发送");

  return (
    <div
      className={`${styles.composerOuter} ${
        compact ? styles.composerOuterCompact : ""
      }`}
    >
      <div
        className={`${styles.composerInner} ${
          compact ? styles.composerInnerCompact : ""
        }`}
      >
        <div
          className={styles.composerCard}
          data-testid="session-composer-card"
        >
          <SessionImagePreviews
            images={images}
            disabled={sending || readingImages}
            onRemove={onRemoveImage}
          />
          <Input.TextArea
            variant="borderless"
            className={styles.composerTextarea}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onPaste={(event) => {
              if (sending || readingImages || turnActive) return;
              const files = Array.from(event.clipboardData.items)
                .filter(
                  (item) =>
                    item.kind === "file" && item.type.startsWith("image/"),
                )
                .map((item) => item.getAsFile())
                .filter((file): file is File => file !== null);
              if (files.length && onImageFiles) {
                event.preventDefault();
                onImageFiles(files);
              }
            }}
            autoSize={{ minRows: compact ? 1 : 2, maxRows: 6 }}
            placeholder={
              mode === "new"
                ? selectedProvider === "oteam"
                  ? t(
                      "workspaceSessions.newOteamPlaceholder",
                      "输入消息开始新会话，或直接点击发送创建空白对话…",
                    )
                  : t("workspaceSessions.inputPlaceholder", "输入消息…")
                : t("workspaceSessions.inputPlaceholder", "输入消息…")
            }
            onPressEnter={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (!e.shiftKey) {
                e.preventDefault();
                if (canSend) onSubmit();
              }
            }}
          />

          <div
            className={`${styles.composerToolbar} ${
              compact ? styles.composerToolbarCompact : ""
            }`}
          >
            <div
              className={`${styles.composerControls} ${
                compact ? styles.composerControlsCompact : ""
              }`}
            >
              {mode === "new" ? (
                <>
                  <Select
                    size="small"
                    variant="borderless"
                    popupMatchSelectWidth={false}
                    style={
                      compact
                        ? { minWidth: 88, maxWidth: 112, flexShrink: 0 }
                        : { minWidth: 124 }
                    }
                    aria-label={t(
                      "workspaceSessions.createEngineLabel",
                      "智能体",
                    )}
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
                            gap: 5,
                            fontSize: 12.5,
                          }}
                        >
                          <ProviderIcon provider={eng.provider} size={13} />
                          <span>
                            {eng.available && eng.can_create
                              ? eng.label
                              : eng.available
                              ? `${eng.label}（${t(
                                  "workspaceSessions.engineCannotCreate",
                                  "无法新建会话",
                                )}）`
                              : `${eng.label}（${t(
                                  "workspaceSessions.engineUnavailable",
                                  "当前不可用",
                                )}）`}
                          </span>
                        </span>
                      ),
                    }))}
                  />
                  {modelOptions.length > 0 && (
                    <Select
                      size="small"
                      variant="borderless"
                      popupMatchSelectWidth={false}
                      allowClear
                      style={
                        compact
                          ? {
                              minWidth: 56,
                              maxWidth: 110,
                              flex: "0 1 110px",
                              overflow: "hidden",
                            }
                          : { minWidth: 126, maxWidth: 210 }
                      }
                      aria-label={t("workspaceSessions.modelLabel", "模型")}
                      placeholder={t(
                        "workspaceSessions.modelDefault",
                        "默认模型",
                      )}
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
                  className={styles.composerIdentity}
                >
                  <ProviderIcon provider={activeProvider} size={13} />
                  <span style={{ fontWeight: 500, flexShrink: 0 }}>
                    {resolvedProviderLabel}
                  </span>
                  {modelOptions.length > 0 ? (
                    <Select
                      size="small"
                      variant="borderless"
                      popupMatchSelectWidth={false}
                      allowClear
                      style={
                        compact
                          ? {
                              minWidth: 56,
                              maxWidth: 124,
                              flex: "0 1 124px",
                              overflow: "hidden",
                            }
                          : { minWidth: 122, maxWidth: 204 }
                      }
                      aria-label={t("workspaceSessions.modelLabel", "模型")}
                      placeholder={t(
                        "workspaceSessions.modelDefault",
                        "默认模型",
                      )}
                      value={cleanSelectedModel || undefined}
                      onChange={(val) => onModelChange(val ?? "")}
                      options={modelOptions.map((m) => ({
                        value: m,
                        label: m,
                      }))}
                    />
                  ) : cleanSelectedModel ? (
                    <span
                      style={{
                        color: "var(--fn-text-tertiary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      · {cleanSelectedModel}
                    </span>
                  ) : null}
                </span>
              )}

              {effortOptions.length > 0 && (
                <Select
                  size="small"
                  variant="borderless"
                  popupMatchSelectWidth={false}
                  allowClear
                  prefix={
                    <Gauge
                      size={12}
                      style={
                        selectedEffort.toLowerCase() === "ultra"
                          ? { color: "#8b5cf6" }
                          : undefined
                      }
                    />
                  }
                  style={{ minWidth: compact ? 64 : 88, flexShrink: 0 }}
                  aria-label={t("workspaceSessions.effortLabel", "思考强度")}
                  placeholder={t("workspaceSessions.effortDefault", "默认强度")}
                  value={selectedEffort || undefined}
                  onChange={(val) => onEffortChange(val ?? "")}
                  labelRender={({ value }) => {
                    const text = String(value ?? "");
                    const isUltra = text.toLowerCase() === "ultra";
                    return (
                      <span
                        style={
                          isUltra
                            ? {
                                fontWeight: 600,
                                background:
                                  "linear-gradient(90deg, #6366f1 0%, #ec4899 100%)",
                                WebkitBackgroundClip: "text",
                                WebkitTextFillColor: "transparent",
                              }
                            : undefined
                        }
                      >
                        {text}
                      </span>
                    );
                  }}
                  optionRender={(option) => {
                    const text = String(option.value ?? "");
                    const isUltra = text.toLowerCase() === "ultra";
                    return (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <Gauge
                          size={13}
                          style={isUltra ? { color: "#8b5cf6" } : undefined}
                        />
                        <span
                          style={
                            isUltra
                              ? {
                                  fontWeight: 600,
                                  background:
                                    "linear-gradient(90deg, #6366f1 0%, #ec4899 100%)",
                                  WebkitBackgroundClip: "text",
                                  WebkitTextFillColor: "transparent",
                                }
                              : undefined
                          }
                        >
                          {text}
                        </span>
                      </span>
                    );
                  }}
                  popupRender={(menu) => (
                    <SessionSpeedOptions
                      menu={menu}
                      speedMode={speedMode}
                      onChange={setSpeedMode}
                    />
                  )}
                  options={effortOptions.map((ef) => ({
                    value: ef,
                    label: ef,
                  }))}
                />
              )}
            </div>

            <div className={styles.composerActions}>
              {onImageFiles && (
                <SessionImagePicker
                  disabled={sending || readingImages || turnActive}
                  onFiles={onImageFiles}
                />
              )}
              {mode === "session" && turnActive && onCancel ? (
                <Tooltip
                  title={
                    cancelling
                      ? t("workspaceSessions.cancellingTurn", "正在中断…")
                      : t("workspaceSessions.cancelTurn", "中断本次输出")
                  }
                >
                  <button
                    type="button"
                    className={styles.stopCircleBtn}
                    disabled={cancelling}
                    data-testid="local-session-cancel-btn"
                    aria-label={
                      cancelling
                        ? t("workspaceSessions.cancellingTurn", "正在中断…")
                        : t("workspaceSessions.cancelTurn", "中断本次输出")
                    }
                    onClick={onCancel}
                  >
                    <Square size={11} fill="currentColor" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip title={sendLabel}>
                  <button
                    type="button"
                    className={styles.sendCircleBtn}
                    disabled={!canSend}
                    data-testid="local-session-send-btn"
                    aria-label={sendLabel}
                    onClick={onSubmit}
                  >
                    <ArrowUp size={15} strokeWidth={2.2} />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        </div>

        <div className={styles.composerFooter}>
          <div className={styles.composerFooterLeft}>
            {mode === "new" ? (
              <>
                <Select
                  size="small"
                  variant="borderless"
                  popupMatchSelectWidth={false}
                  prefix={<Folder size={12} />}
                  style={{
                    minWidth: compact ? 96 : 112,
                    maxWidth: compact ? 180 : 240,
                  }}
                  aria-label={t(
                    "workspaceSessions.createWorkspaceLabel",
                    "工作区",
                  )}
                  value={selectedWorkspaceId}
                  onChange={onWorkspaceChange}
                  options={workspaces.map((ws) => ({
                    value: ws.workspace_id,
                    label: ws.workspace_name,
                    branch: ws.branch,
                  }))}
                  optionRender={(option) => (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span>{option.label}</span>
                      {option.data.branch && (
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--fn-text-tertiary)",
                          }}
                        >
                          {option.data.branch}
                        </span>
                      )}
                    </span>
                  )}
                />
                {headerBranch && (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: 12,
                      color: "var(--fn-text-tertiary)",
                    }}
                  >
                    <GitBranch size={12} />
                    <span>{headerBranch}</span>
                  </span>
                )}
              </>
            ) : (
              headerWorkspaceName && (
                <button
                  type="button"
                  className={styles.composerFooterLink}
                  onClick={() => onOpenWorkspace(headerWorkspaceId)}
                >
                  <Folder size={12} />
                  <span>{headerWorkspaceName}</span>
                  {headerBranch && (
                    <>
                      <GitBranch size={11} style={{ marginInlineStart: 4 }} />
                      <span>{headerBranch}</span>
                    </>
                  )}
                </button>
              )
            )}
            {mode === "session" && changedCount > 0 && onOpenChangesDrawer && (
              <button
                type="button"
                className={styles.composerFooterLink}
                data-testid="composer-changes-pill"
                style={{ color: "var(--fn-color-brand)" }}
                onClick={onOpenChangesDrawer}
              >
                <span>
                  {t("workspaceSessions.changedFilesPill", {
                    count: changedCount,
                    defaultValue: `已改动 ${changedCount} 个文件`,
                  })}
                </span>
              </button>
            )}
          </div>
          {!compact && (
            <span className={styles.composerFooterHint}>
              {t(
                "workspaceSessions.composerShortcut",
                "Enter 发送 · Shift+Enter 换行",
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
