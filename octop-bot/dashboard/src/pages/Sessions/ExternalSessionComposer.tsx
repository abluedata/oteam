import {
  useContext,
  useImperativeHandle,
  useMemo,
  useRef,
  type ComponentRef,
} from "react";
import { useTranslation } from "react-i18next";
import { Input, Select, Tooltip } from "antd";
import { ArrowUp, Folder, Gauge, GitBranch, Square } from "lucide-react";
import type {
  LocalSessionEngineInfo,
  LocalSessionImage,
  LocalSessionMessage,
  LocalSessionProvider,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { cleanModelName, providerDisplayLabel } from "./SessionProviderBadge";
import {
  SessionImagePicker,
  SessionImagePreviews,
} from "./SessionImageAttachments";
import {
  CompletionToggle,
  usePromptCompletion,
} from "../../components/PromptCompletion";
import { PromptPolish } from "../../components/PromptPolish";
import { ComposerTypingEffect } from "../../components/ComposerTypingEffect";
import { SessionAgentPicker } from "./SessionAgentPicker";
import { SessionSpeedOptions } from "./SessionSpeedOptions";
import { WorkspaceReference } from "./WorkspaceReference";
import styles from "./SessionsComposer.module.less";

interface Props {
  mode: "new" | "session";
  compact?: boolean;
  draft: string;
  draftKey?: string;
  messages?: LocalSessionMessage[];
  images?: LocalSessionImage[];
  readingImages?: boolean;
  onImageFiles?: (files: File[]) => void;
  onRemoveImage?: (index: number) => void;
  sending: boolean;
  cancelling?: boolean;
  turnActive: boolean;
  canPrepareNext?: boolean;
  canCreate: boolean;
  engines: LocalSessionEngineInfo[];
  visibleEngines: LocalSessionEngineInfo[];
  onRefreshAgents?: () => Promise<boolean>;
  workspaces: LocalSessionWorkspaceGroup[];
  sessionProvider?: LocalSessionProvider;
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
  draftKey,
  messages,
  images = [],
  readingImages = false,
  onImageFiles,
  onRemoveImage,
  sending,
  cancelling = false,
  turnActive,
  canPrepareNext = false,
  canCreate,
  engines,
  visibleEngines,
  onRefreshAgents,
  workspaces,
  sessionProvider,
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

  const card = useRef<HTMLDivElement>(null);
  const input = useRef<ComponentRef<typeof Input.TextArea>>(null);
  const scope = JSON.stringify([
    draftKey,
    activeProvider,
    selectedWorkspaceId,
    selectedModel,
  ]);
  const apply = (value: string) => {
    onDraftChange(value);
    input.current?.focus({ cursor: "end" });
  };
  const completion = usePromptCompletion({
    scope,
    draft,
    messages,
    disabled: sending || turnActive,
    apply,
  });
  const reference = useContext(WorkspaceReference);
  useImperativeHandle(reference, () => (workspaceId: string, path: string) => {
    if (sending || workspaceId !== headerWorkspaceId) return false;
    const quoted = /\s/.test(path) ? JSON.stringify(path) : path;
    onDraftChange(
      draft + (draft && !/\s$/.test(draft) ? " " : "") + "@" + quoted + " ",
    );
    requestAnimationFrame(() => input.current?.focus({ cursor: "end" }));
    return true;
  });

  const resolvedProviderLabel = providerDisplayLabel(
    activeProvider,
    activeProviderLabel || activeEngineInfo?.label,
  );

  const effortOptions = useMemo(() => {
    const items = [...(activeEngineInfo?.efforts ?? [])];
    const current = selectedEffort.trim();
    if (current && !items.includes(current)) {
      items.unshift(current);
    }
    return items;
  }, [activeEngineInfo?.efforts, selectedEffort]);

  const cleanSelectedModel = cleanModelName(selectedModel);
  const imagesDisabled = sending || readingImages;
  const canSend =
    !imagesDisabled &&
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
          ref={card}
          className={styles.composerCard}
          data-testid="session-composer-card"
        >
          <SessionImagePreviews
            images={images}
            disabled={imagesDisabled}
            onRemove={onRemoveImage}
          />
          <Input.TextArea
            {...completion.inputProps}
            ref={input}
            variant="borderless"
            className={styles.composerTextarea}
            value={draft}
            readOnly={sending}
            onChange={(e) => onDraftChange(e.target.value)}
            onPaste={(event) => {
              if (imagesDisabled || !onImageFiles) return;
              const { files, items } = event.clipboardData;
              const pasted = files?.length
                ? Array.from(files)
                : Array.from(items)
                    .filter((item) => item.kind === "file")
                    .map((item) => item.getAsFile());
              const screenshots = pasted.filter(
                (file): file is File => !!file?.type.startsWith("image/"),
              );
              if (screenshots.length) {
                event.preventDefault();
                onImageFiles(screenshots);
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

          {completion.preview}
          <ComposerTypingEffect />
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
              <SessionAgentPicker
                composer={card}
                engines={engines}
                visible={visibleEngines}
                label={resolvedProviderLabel}
                provider={activeProvider}
                inSession={mode === "session"}
                sessionProvider={sessionProvider}
                locked={
                  mode === "session" &&
                  (sending || cancelling || (turnActive && !canPrepareNext))
                }
                model={cleanSelectedModel}
                onProvider={onProviderChange}
                onModel={(value) => {
                  onModelChange(value);
                  input.current?.focus({ preventScroll: true });
                }}
                onRefresh={onRefreshAgents}
              />
              {effortOptions.length > 0 && (
                <Select
                  size="small"
                  variant="borderless"
                  popupMatchSelectWidth={false}
                  allowClear
                  prefix={
                    <Gauge
                      size={14}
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
                        className={styles.pickerLabel}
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
                      <span className={styles.pickerLabel}>
                        <Gauge
                          size={14}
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
                  popupRender={(menu) =>
                    activeEngineInfo?.efforts.includes("low") ? (
                      <SessionSpeedOptions
                        menu={menu}
                        speedMode={
                          selectedEffort === "low" ? "fast" : "standard"
                        }
                        onChange={(mode) => {
                          if (mode === "fast") onEffortChange("low");
                          else if (selectedEffort === "low") onEffortChange("");
                        }}
                      />
                    ) : (
                      menu
                    )
                  }
                  options={effortOptions.map((ef) => ({
                    value: ef,
                    label: ef,
                  }))}
                />
              )}
            </div>

            <div className={styles.composerActions}>
              <CompletionToggle />
              <PromptPolish
                scope={scope}
                draft={draft}
                disabled={sending || turnActive}
                apply={apply}
              />
              {onImageFiles && (
                <SessionImagePicker
                  disabled={imagesDisabled}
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
          {mode === "session" &&
          sessionProvider &&
          !sending &&
          !cancelling &&
          (sessionProvider !== activeProvider || canPrepareNext) &&
          (!turnActive || canPrepareNext) ? (
            <span
              className={styles.handoffDestination}
              role="status"
              data-testid="handoff-destination"
            >
              {sessionProvider === activeProvider
                ? t("workspaceSessions.prepareNext")
                : t("workspaceSessions.handoffDestination", {
                    name: resolvedProviderLabel,
                    defaultValue: "下一条由 {{name}} 接手",
                  })}
            </span>
          ) : (
            !compact && (
              <span className={styles.composerFooterHint}>
                {t(
                  "workspaceSessions.composerShortcut",
                  "Enter 发送 · Shift+Enter 换行",
                )}
              </span>
            )
          )}
        </div>
      </div>
    </div>
  );
}
