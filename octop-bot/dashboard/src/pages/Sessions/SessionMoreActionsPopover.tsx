import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Popover, Switch } from "antd";
import {
  ArrowLeft,
  BarChart3,
  ChevronRight,
  Columns2,
  Copy,
  Crosshair,
  ExternalLink,
  FileText,
  FolderOpen,
  Link2,
  List,
  MessageSquare,
  MoreHorizontal,
  OctagonX,
  Plus,
  Rows2,
  SquareTerminal,
  Terminal,
  Upload,
  Users,
} from "lucide-react";
import {
  localSessionsApi,
  type LocalSessionMessage,
  type LocalSessionSummary,
  type LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { message } from "../../utils/antdMessage";
import { copyText } from "../../utils/copyText";
import { stripThinkTags } from "../Chat/utils/messageContent";
import {
  getCachedSessionDetail,
  setCachedSessionDetail,
} from "./sessionCaches";
import { formatRelativeAge } from "./SessionProviderBadge";
import sharedStyles from "./Sessions.module.less";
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
  createdAt: number | null;
  metricCount: number;
}

const DOC_PATH_RE =
  /(?:^|[\s`"'(\[])((?:[\w.-]+\/)*[\w.\u4e00-\u9fa5-]+\.(?:md|mdx|txt|pdf|html|json|ya?ml|csv|png|jpe?g|webp|svg|docx|xlsx))(?=[\s`"')\].,;:!?]|$)/giu;

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

function buildTurns(messages: LocalSessionMessage[]): TurnEntry[] {
  const turns: TurnEntry[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    const prompt = msg.content.trim() || "(空消息)";
    let preview = "";
    let metricCount = 0;
    let replyTs = msg.created_at;
    for (let j = i + 1; j < messages.length; j += 1) {
      const next = messages[j];
      if (next.role === "user") break;
      if (next.role === "assistant") {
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
      prompt,
      preview: preview || "（无文本回复）",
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
    const text = msg.content || "";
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
  const [fetchedMessages, setFetchedMessages] = useState<LocalSessionMessage[]>(
    [],
  );

  const sessionKey = session?.session_key ?? "";

  useEffect(() => {
    if (!open || propMessages || !sessionKey || session?.provider === "oteam") {
      return;
    }
    const cached = getCachedSessionDetail(sessionKey);
    if (cached?.messages) {
      setFetchedMessages(cached.messages);
      return;
    }
    let cancelled = false;
    void localSessionsApi
      .detail(sessionKey)
      .then((res) => {
        if (cancelled) return;
        setCachedSessionDetail(sessionKey, res);
        setFetchedMessages(res.messages);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, propMessages, session?.provider, sessionKey]);

  const effectiveMessages = useMemo(() => {
    if (propMessages) return propMessages;
    if (sessionKey) {
      const cached = getCachedSessionDetail(sessionKey);
      if (cached?.messages?.length) return cached.messages;
    }
    return fetchedMessages;
  }, [fetchedMessages, propMessages, sessionKey]);

  const turns = useMemo(
    () => buildTurns(effectiveMessages),
    [effectiveMessages],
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

  const buildMarkdownExport = (): string => {
    const title = session?.title || "会话导出";
    const lines: string[] = [
      `# ${title}`,
      "",
      ...(sessionKey ? [`- Session ID: \`${sessionKey}\``] : []),
      ...(session?.cwd ? [`- 工作目录: \`${session.cwd}\``] : []),
      "",
    ];
    for (const msg of effectiveMessages) {
      const heading = msg.role === "user" ? "## 用户" : "## 助手";
      const body =
        msg.role === "user" ? msg.content : stripThinkTags(msg.content);
      if (!body.trim()) continue;
      lines.push(heading, "", body.trim(), "");
    }
    return lines.join("\n");
  };

  const handleShareAndExport = async () => {
    const md = buildMarkdownExport();
    await copyText(md);
    try {
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safeName = (session?.title || "session")
        .replace(/[\\/:*?"<>|]+/g, "-")
        .slice(0, 48);
      a.href = url;
      a.download = `${safeName || "session"}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // Fallback in non-browser/jsdom test envs: clipboard copy already succeeded.
    }
    message.success(
      t(
        "workspaceSessions.exportedMarkdown",
        "已导出会话 Markdown 并复制到剪贴板",
      ),
    );
    setOpen(false);
  };

  const handleShareToChat = async () => {
    const shareUrl = sessionKey
      ? `${window.location.origin}/sessions/s/${encodeURIComponent(sessionKey)}`
      : window.location.href;
    const summary = `【会话分享】${
      session?.title || "未命名会话"
    }\n${shareUrl}`;
    await copyText(summary);
    setOpen(false);
    message.success(
      t("workspaceSessions.sharedToChatCopied", "已复制会话摘要，正在前往聊天"),
    );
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

  const renderMenuView = () => (
    <div className={styles.menuWrap} data-testid="session-more-menu">
      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-overview"
        disabled={!sessionKey}
        onClick={() => {
          setOverviewTab("turns");
          setView("overview");
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <List size={14} />
          </span>
          <span>{t("workspaceSessions.conversationOverview", "对话概览")}</span>
        </span>
        <span className={styles.menuBadge}>{turns.length}</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-export"
        disabled={!sessionKey && effectiveMessages.length === 0}
        onClick={() => void handleShareAndExport()}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Upload size={14} />
          </span>
          <span>{t("workspaceSessions.shareAndExport", "分享与导出")}</span>
        </span>
      </button>

      {onNewTab && (
        <button
          type="button"
          className={styles.menuItem}
          data-testid="session-action-new-tab"
          onClick={() => {
            setOpen(false);
            onNewTab();
          }}
        >
          <span className={styles.menuItemLeft}>
            <span className={styles.menuItemIcon}>
              <Plus size={14} />
            </span>
            <span>{t("workspaceSessions.newTab", "新建标签页")}</span>
          </span>
          <span className={styles.menuItemShortcut}>⇧⌘T</span>
        </button>
      )}

      {onToggleTerminalMode && (
        <button
          type="button"
          className={styles.menuItem}
          data-testid="session-action-terminal-mode"
          onClick={() => {
            setOpen(false);
            onToggleTerminalMode();
          }}
        >
          <span className={styles.menuItemLeft}>
            <span className={styles.menuItemIcon}>
              <Terminal size={14} />
            </span>
            <span>
              {terminalMode
                ? t("workspaceSessions.exitTerminalMode", "退出终端形态")
                : t("workspaceSessions.terminalMode", "终端形态")}
            </span>
          </span>
          <span className={styles.menuItemShortcut}>⌃`</span>
        </button>
      )}

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-locate"
        disabled={!sessionKey}
        onClick={handleLocateInRail}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Crosshair size={14} />
          </span>
          <span>{t("workspaceSessions.locateInRail", "在侧栏中定位")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⇧⌘L</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-docs"
        disabled={!sessionKey && !workspaceId}
        onClick={() => {
          setOverviewTab("docs");
          setView("overview");
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <FileText size={14} />
          </span>
          <span>
            {t("workspaceSessions.viewSessionDocs", "看这个会话做出的文档")}
          </span>
        </span>
      </button>

      <div className={styles.menuDivider} />

      <div
        className={`${styles.menuItem} ${styles.menuItemDisabled}`}
        aria-disabled="true"
        data-testid="session-action-share-members"
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Users size={14} />
          </span>
          <span>{t("workspaceSessions.shareWithMembers", "共享给成员")}</span>
        </span>
        <Switch size="small" disabled checked={false} />
      </div>

      <button
        type="button"
        className={styles.usageMenuBlock}
        data-testid="session-action-usage"
        onClick={() => {
          if (sessionKey) {
            setOverviewTab("turns");
            setView("overview");
          }
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <BarChart3 size={14} />
          </span>
          <span style={{ fontSize: 13, color: "var(--fn-text-primary)" }}>
            {t("workspaceSessions.sessionUsage", "本会话用量")}
          </span>
        </span>
        <span className={styles.usageSubline}>
          ≈ {creditsText} 额度 · {tokensText} tokens
        </span>
      </button>

      <div className={styles.menuDivider} />

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-share-chat"
        disabled={!sessionKey}
        onClick={() => void handleShareToChat()}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <MessageSquare size={14} />
          </span>
          <span>{t("workspaceSessions.shareToChat", "分享到聊天")}</span>
        </span>
      </button>

      <div className={styles.menuDivider} />

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-split-right"
        disabled={narrow || !canSplit || !onSplitRight}
        onClick={() => {
          setOpen(false);
          onSplitRight?.();
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Columns2 size={14} />
          </span>
          <span>{t("workspaceSessions.splitRight", "向右分割")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⌘D</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-split-down"
        disabled={narrow || !canSplit || !onSplitDown}
        onClick={() => {
          setOpen(false);
          onSplitDown?.();
        }}
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <Rows2 size={14} />
          </span>
          <span>{t("workspaceSessions.splitDown", "向下分割")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⇧⌘D</span>
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-move-group"
        disabled
        aria-disabled="true"
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <ExternalLink size={14} />
          </span>
          <span>{t("workspaceSessions.moveToGroup", "移到分组")}</span>
        </span>
        <ChevronRight size={14} className={styles.menuItemShortcut} />
      </button>

      <button
        type="button"
        className={styles.menuItem}
        data-testid="session-action-open-terminal"
        disabled
        aria-disabled="true"
      >
        <span className={styles.menuItemLeft}>
          <span className={styles.menuItemIcon}>
            <SquareTerminal size={14} />
          </span>
          <span>{t("workspaceSessions.openTerminal", "打开终端")}</span>
        </span>
        <span className={styles.menuItemShortcut}>⌃⇧`</span>
      </button>

      {workspaceId && (
        <button
          type="button"
          className={styles.menuItem}
          onClick={() => {
            setOpen(false);
            onOpenWorkspace(workspaceId);
          }}
        >
          <span className={styles.menuItemLeft}>
            <span className={styles.menuItemIcon}>
              <FolderOpen size={14} />
            </span>
            <span>{openWsLabel}</span>
          </span>
        </button>
      )}

      {showCancel && onCancel && (
        <>
          <div className={styles.menuDivider} />
          <button
            type="button"
            className={`${styles.menuItem} ${styles.menuItemDanger}`}
            disabled={cancelling}
            onClick={() => {
              setOpen(false);
              onCancel();
            }}
          >
            <span className={styles.menuItemLeft}>
              <OctagonX size={14} />
              <span>
                {cancelling
                  ? t("workspaceSessions.cancellingTurn", "正在中断…")
                  : t("workspaceSessions.cancelTurn", "中断本次输出")}
              </span>
            </span>
          </button>
        </>
      )}
    </div>
  );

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
        {overviewTab === "turns" ? (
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
                  <span className={styles.turnPreview}>{turn.preview}</span>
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
                        void copyText(`${turn.prompt}\n\n${turn.preview}`);
                        message.success(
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
          docs.map((docPath) => (
            <button
              key={docPath}
              type="button"
              className={styles.docRow}
              onClick={() => {
                setOpen(false);
                onToggleDrawer?.("files");
              }}
            >
              <FileText size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
              <span className={styles.docPath} title={docPath}>
                {docPath}
              </span>
            </button>
          ))
        )}
      </div>

      <div className={styles.overviewFooterRow}>
        <span>{t("workspaceSessions.usageShort", "用量")}</span>
        <span className={styles.usageValue}>
          {tokensText} tokens ≈ {creditsText} 额度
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
                void copyText(sessionKey);
                message.success(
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
      content={view === "overview" ? renderOverviewView() : renderMenuView()}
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
