import { LocalFileMenu } from "../../components/LocalFileMenu";
import { useMemo, useState } from "react";
import { useHref, useNavigate } from "react-router-dom";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Popover } from "antd";
import { ArrowLeft, Copy, FileText, Link2, MoreHorizontal } from "lucide-react";
import {
  type LocalSessionMessage,
  type LocalSessionSummary,
  type LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { message } from "../../utils/antdMessage";
import { copyText } from "../../utils/copyText";
import { stripThinkTags } from "../Chat/utils/messageContent";
import { useSessionOverviewMessages } from "./useSessionOverviewMessages";
import { parseSessionFileLink } from "./sessionFileLink";
import { openSessionWorkspaceLink } from "./sessionWorkspaceLinkNavigation";
import {
  formatRelativeAge,
  formatTurnIdentity,
  providerDisplayLabel,
} from "./SessionProviderBadge";
import sharedStyles from "./Sessions.module.less";
import { SessionActionsMenu } from "./SessionActionsMenu";
import styles from "./SessionMoreActions.module.less";

export const SESSION_SCROLL_EVENT = "octop:session-scroll-to-msg";

export interface SessionScrollDetail {
  sessionKey: string;
  messageId: string;
}

interface TurnEntry {
  index: number;
  userMessageId: string;
  prompt: string;
  preview: string;
  provider?: LocalSessionMessage["provider"];
  createdAt: number | null;
  metricCount: number;
}

const DOC_PATH_RE =
  /(?:^|[\s`"'([])((?:[\w.-]+\/)*[\w.\u4e00-\u9fa5-]+\.(?:md|mdx|txt|pdf|html|json|ya?ml|csv|png|jpe?g|webp|svg|docx|xlsx))(?=[\s`"')\].,;:!?]|$)/giu;

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

function buildTurns(
  messages: LocalSessionMessage[],
  t: TFunction,
): TurnEntry[] {
  const turns: TurnEntry[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    const prompt =
      msg.content.trim() ||
      msg.images?.map((image) => image.name).join(", ") ||
      t("workspaceSessions.emptyMessage");
    let responder: LocalSessionMessage | undefined;
    let preview = "";
    let metricCount = 0;
    let replyTs = msg.created_at;
    for (let j = i + 1; j < messages.length; j += 1) {
      const next = messages[j];
      if (next.role === "user") break;
      if (next.role === "assistant") {
        responder ??= next;
        const cleaned = stripThinkTags(next.content);
        if (!preview && cleaned) {
          preview = cleaned.replace(/\s+/g, " ").trim();
        }
        if (next.created_at) replyTs = next.created_at;
        metricCount += cleaned.length;
      }
    }
    if (metricCount === 0) {
      metricCount = prompt.length;
    }
    turns.push({
      index: turns.length + 1,
      userMessageId: msg.message_id,
      provider: responder?.provider,
      prompt,
      preview: preview || t("workspaceSessions.noTextReply"),
      createdAt: replyTs,
      metricCount,
    });
  }
  return turns;
}

function extractSessionDocs(messages: LocalSessionMessage[]): string[] {
  const seen = new Set<string>();
  const docs: string[] = [];
  for (const msg of messages) {
    if (msg.role === "system") continue;
    const text =
      msg.role === "assistant" ? stripThinkTags(msg.content) : msg.content;
    DOC_PATH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = DOC_PATH_RE.exec(text)) !== null) {
      const candidate = m[1].replace(/^\.\//, "").trim();
      if (!candidate || candidate.startsWith("http")) continue;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        docs.push(candidate);
      }
    }
  }
  return docs;
}

function computeTotalTokens(messages: LocalSessionMessage[]): number {
  let maxCumulative = 0;
  let sumContext = 0;
  let charFallback = 0;
  for (const msg of messages) {
    if (
      typeof msg.cumulative_tokens === "number" &&
      msg.cumulative_tokens > maxCumulative
    ) {
      maxCumulative = msg.cumulative_tokens;
    }
    if (typeof msg.context_tokens === "number" && msg.context_tokens > 0) {
      sumContext += msg.context_tokens;
    }
    charFallback += (msg.content?.length ?? 0) + (msg.thinking?.length ?? 0);
  }
  if (maxCumulative > 0) return maxCumulative;
  if (sumContext > 0) return sumContext;
  return Math.round(charFallback / 3);
}

export function revealSessionInRail(
  sessionKey: string | null | undefined,
): boolean {
  if (!sessionKey) return false;
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(`local-session-row-${sessionKey}`)
      : `local-session-row-${sessionKey.replace(/"/g, '\\"')}`;
  const el = document.querySelector<HTMLElement>(`[data-testid="${escaped}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  const prevBoxShadow = el.style.boxShadow;
  el.style.boxShadow = "0 0 0 2px var(--fn-color-brand, #4f46e5)";
  window.setTimeout(() => {
    el.style.boxShadow = prevBoxShadow;
  }, 1400);
  return true;
}

interface Props {
  session: LocalSessionSummary | null;
  messages?: LocalSessionMessage[];
  workspaceId: string;
  directWorkspace: boolean;
  workspaces?: LocalSessionWorkspaceGroup[];
  narrow: boolean;
  canSplit: boolean;
  terminalMode?: boolean;
  showCancel?: boolean;
  cancelling?: boolean;
  iconSize?: number;
  onNewTab?: () => void;
  onToggleTerminalMode?: () => void;
  onSplitRight?: () => void;
  onSplitDown?: () => void;
  onToggleDrawer?: (tab?: "files" | "git") => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onCancel?: () => void;
}

type PanelView = "menu" | "overview";

export function SessionMoreActionsPopover({
  session,
  messages: propMessages,
  workspaceId,
  directWorkspace,
  narrow,
  canSplit,
  terminalMode = false,
  showCancel = false,
  cancelling = false,
  iconSize = 13,
  onNewTab,
  onToggleTerminalMode,
  onSplitRight,
  onSplitDown,
  onToggleDrawer,
  onOpenWorkspace,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PanelView>("menu");
  const [overviewTab, setOverviewTab] = useState<"turns" | "docs">("turns");
  const sessionKey = session?.session_key ?? "";
  const shareHref = useHref(`/sessions/s/${encodeURIComponent(sessionKey)}`);
  const {
    messages: effectiveMessages,
    loading,
    failed,
  } = useSessionOverviewMessages(open, session, propMessages);

  const multipleProviders = useMemo(
    () =>
      new Set(
        effectiveMessages
          .filter((m) => m.role === "assistant" && m.provider)
          .map((m) => m.provider),
      ).size > 1,
    [effectiveMessages],
  );
  const turns = useMemo(
    () => buildTurns(effectiveMessages, t),
    [effectiveMessages, t],
  );
  const reversedTurns = useMemo(() => [...turns].reverse(), [turns]);
  const docs = useMemo(
    () => extractSessionDocs(effectiveMessages),
    [effectiveMessages],
  );
  const totalTokens = useMemo(
    () => computeTotalTokens(effectiveMessages),
    [effectiveMessages],
  );
  const tokensText = formatCompactCount(totalTokens);
  const creditsText =
    totalTokens > 0 ? (totalTokens / 1_620_000).toFixed(2) : "0.00";

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setView("menu");
    }
  };

  const copyWithFeedback = async (text: string, success: string) => {
    if (await copyText(text)) {
      message.success(success);
      return true;
    }
    message.error(t("common.copyFailed"));
    return false;
  };

  const handleShareAndExport = async () => {
    const title = session?.title || t("workspaceSessions.untitledSession");
    const lines = [
      `# ${title}`,
      "",
      ...(sessionKey ? [`- Session ID: \`${sessionKey}\``] : []),
      ...(session?.cwd
        ? [`- ${t("workspaceSessions.workingDirectory")}: \`${session.cwd}\``]
        : []),
      "",
    ];
    const headerLength = lines.length;
    for (const msg of effectiveMessages) {
      if (msg.role === "system") continue;
      const user = msg.role === "user";
      const body = [
        user ? msg.content : stripThinkTags(msg.content),
        ...(msg.images ?? []).map((image) => image.name),
      ]
        .filter(Boolean)
        .join("\n")
        .trim();
      if (!body) continue;
      const heading = t(
        user
          ? "workspaceSessions.exportUser"
          : "workspaceSessions.exportAssistant",
      );
      const identity =
        multipleProviders && !user && msg.provider
          ? ` (${formatTurnIdentity(
              msg.provider,
              undefined,
              msg.model ||
                (msg.provider === session?.provider
                  ? session?.model
                  : undefined),
            )})`
          : "";
      lines.push(`## ${heading}${identity}`, "", body, "");
    }
    if (lines.length === headerLength) {
      message.info(t("workspaceSessions.noTurnsYet"));
      return;
    }
    const md = lines.join("\n");
    const copied = await copyText(md);
    const a = document.createElement("a");
    try {
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      a.href = URL.createObjectURL(blob);
      a.download = `${title.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 48)}.md`;
      document.body.appendChild(a);
      a.click();
      if (copied) message.success(t("workspaceSessions.exportedMarkdown"));
      else message.warning(t("workspaceSessions.exportedOnly"));
      setOpen(false);
    } catch {
      if (copied) message.warning(t("workspaceSessions.copiedOnly"));
      else message.error(t("workspaceSessions.exportFailed"));
    } finally {
      a.remove();
      if (a.href) URL.revokeObjectURL(a.href);
    }
  };

  const handleShareToChat = async () => {
    const title = session?.title || t("workspaceSessions.untitledSession");
    const shareUrl = new URL(shareHref, window.location.href).href;
    if (
      !(await copyWithFeedback(
        `${t("workspaceSessions.shareSummary", { title })}\n${shareUrl}`,
        t("workspaceSessions.sharedToChatCopied"),
      ))
    )
      return;
    setOpen(false);
    navigate("/chat");
  };

  const handleLocateInRail = () => {
    const ok = revealSessionInRail(sessionKey);
    setOpen(false);
    if (!ok) {
      message.info(
        t(
          "workspaceSessions.locateInRailUnavailable",
          "当前侧栏筛选下未找到该会话",
        ),
      );
    }
  };

  const handleJumpToTurn = (messageId: string) => {
    if (sessionKey) {
      window.dispatchEvent(
        new CustomEvent<SessionScrollDetail>(SESSION_SCROLL_EVENT, {
          detail: { sessionKey, messageId },
        }),
      );
    }
    setOpen(false);
  };

  const shortSessionId =
    sessionKey.length > 18
      ? `${sessionKey.slice(0, 15)}...`
      : sessionKey || "-";

  const openWsLabel = directWorkspace
    ? t("workspaceSessions.openWorkspace", "打开工作区")
    : t("workspaceSessions.openWorkspaceList", "查看工作区列表");

  const renderOverviewView = () => (
    <div className={styles.overviewWrap} data-testid="session-overview-panel">
      <div className={styles.overviewHeader}>
        <div className={styles.segmented} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={overviewTab === "turns"}
            className={`${styles.segBtn} ${
              overviewTab === "turns" ? styles.segBtnActive : ""
            }`}
            onClick={() => setOverviewTab("turns")}
          >
            <span>{t("workspaceSessions.overviewTurns", "轮次")}</span>
            <span className={styles.segCount}>{turns.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={overviewTab === "docs"}
            className={`${styles.segBtn} ${
              overviewTab === "docs" ? styles.segBtnActive : ""
            }`}
            onClick={() => setOverviewTab("docs")}
          >
            <span>{t("workspaceSessions.overviewDocs", "文档")}</span>
            <span className={styles.segCount}>{docs.length}</span>
          </button>
        </div>
        <button
          type="button"
          className={sharedStyles.iconBtn}
          aria-label={t("common.back", "返回")}
          onClick={() => setView("menu")}
        >
          <ArrowLeft size={13} />
        </button>
      </div>

      <div className={styles.overviewList}>
        {loading || failed ? (
          <div className={styles.overviewEmpty}>
            {t(loading ? "common.loading" : "workspaceSessions.loadFailed")}
          </div>
        ) : overviewTab === "turns" ? (
          reversedTurns.length === 0 ? (
            <div className={styles.overviewEmpty}>
              {t("workspaceSessions.noTurnsYet", "当前会话暂无对话轮次")}
            </div>
          ) : (
            reversedTurns.map((turn, idx) => (
              <button
                key={turn.userMessageId}
                type="button"
                className={styles.turnRow}
                data-testid={`session-overview-turn-${turn.index}`}
                onClick={() => handleJumpToTurn(turn.userMessageId)}
              >
                <span className={styles.turnIndex}>{turn.index}</span>
                <span className={styles.turnBody}>
                  <span className={styles.turnPrompt}>{turn.prompt}</span>
                  <span className={styles.turnPreview}>
                    {multipleProviders &&
                      turn.provider &&
                      `${providerDisplayLabel(turn.provider)} · `}
                    {turn.preview}
                  </span>
                </span>
                <span className={styles.turnMeta}>
                  {idx === 0 ? (
                    <span
                      role="button"
                      tabIndex={-1}
                      title={t(
                        "workspaceSessions.copyTurnLink",
                        "复制本轮内容",
                      )}
                      onClick={(e) => {
                        e.stopPropagation();
                        void copyWithFeedback(
                          `${turn.prompt}\n\n${turn.preview}`,
                          t("workspaceSessions.turnCopied", "已复制该轮摘要"),
                        );
                      }}
                    >
                      <Link2 size={12} />
                    </span>
                  ) : (
                    <span>{formatRelativeAge(turn.createdAt)}</span>
                  )}
                  <span>{formatCompactCount(turn.metricCount)}</span>
                </span>
              </button>
            ))
          )
        ) : docs.length === 0 ? (
          <div className={styles.overviewEmpty}>
            {t("workspaceSessions.noDocsYet", "当前会话暂未提及文档文件")}
          </div>
        ) : (
          docs.map((docPath) => {
            const root = session?.cwd || session?.workspace_path;
            const file = parseSessionFileLink(docPath, root);
            return (
              <LocalFileMenu key={docPath} path={file?.path ?? ""} root={root}>
                <button
                  type="button"
                  className={styles.docRow}
                  onClick={() => {
                    setOpen(false);
                    if (!file || !openSessionWorkspaceLink(sessionKey, file)) {
                      onToggleDrawer?.("files");
                    }
                  }}
                >
                  <FileText size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
                  <span className={styles.docPath} title={docPath}>
                    {docPath}
                  </span>
                </button>
              </LocalFileMenu>
            );
          })
        )}
      </div>

      <div className={styles.overviewFooterRow}>
        <span>{t("workspaceSessions.usageShort", "用量")}</span>
        <span className={styles.usageValue}>
          {tokensText} tokens ≈ {creditsText} {t("workspaceSessions.credits")}
        </span>
      </div>

      {sessionKey && (
        <div className={styles.overviewFooterRow}>
          <span className={styles.sessionIdLabel}>SESSION ID</span>
          <span className={styles.sessionIdRight}>
            <span title={sessionKey}>{shortSessionId}</span>
            <button
              type="button"
              className={sharedStyles.iconBtn}
              style={{ width: 22, height: 22 }}
              aria-label={t(
                "workspaceSessions.copySessionId",
                "复制 Session ID",
              )}
              onClick={() => {
                void copyWithFeedback(
                  sessionKey,
                  t("workspaceSessions.sessionIdCopied", "已复制 Session ID"),
                );
              }}
            >
              <Copy size={12} />
            </button>
          </span>
        </div>
      )}
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      styles={{ body: { padding: 0, borderRadius: 12, overflow: "hidden" } }}
      content={
        view === "overview" ? (
          renderOverviewView()
        ) : (
          <SessionActionsMenu
            {...{
              sessionKey,
              workspaceId,
              narrow,
              canSplit,
              terminalMode,
              showCancel,
              cancelling,
              onNewTab,
              onToggleTerminalMode,
              onSplitRight,
              onSplitDown,
              onOpenWorkspace,
              onCancel,
              setOpen,
              setOverviewTab,
              setView,
              openWsLabel,
              creditsText,
              tokensText,
              handleShareAndExport,
              handleShareToChat,
              handleLocateInRail,
            }}
            messageCount={effectiveMessages.length}
            turnCount={loading ? "…" : failed ? "—" : turns.length}
          />
        )
      }
    >
      <button
        type="button"
        className={sharedStyles.iconBtn}
        data-testid="session-more-actions-btn"
        aria-label={t("common.more", "更多")}
      >
        <MoreHorizontal size={iconSize} />
      </button>
    </Popover>
  );
}
