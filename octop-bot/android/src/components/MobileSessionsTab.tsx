import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  Info,
  MessageSquareText,
  Plus,
  RefreshCw,
  Send,
  Square,
  Wrench,
} from "lucide-react";
import type {
  LocalSessionDetail,
  LocalSessionEngineInfo,
  LocalSessionMessage,
  LocalSessionProvider,
  LocalSessionsOverview,
  LocalSessionSummary,
  MobileV1Api,
} from "../api/mobileV1Api";
import { tapHaptic } from "../native/capacitorBridge";
import shellStyles from "./MobileShell.module.less";
import extra from "./MobileV1Extra.module.less";

interface MobileSessionsTabProps {
  v1Api?: MobileV1Api;
  searchQuery: string;
  initialWorkspaceFilter?: string | null;
  onClearWorkspaceFilter?: () => void;
  onOpenWorkspace: (workspaceId: string) => void;
  onDetailVisibilityChange?: (open: boolean) => void;
}

const PAGE_SIZE = 40;

function formatAge(ts: number | null): string {
  if (!ts) return "";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

function formatTurnLabel(
  providerLabel: string,
  model?: string,
  effort?: string,
): string {
  const parts = [providerLabel || "AI"];
  if (model && !["openai", "anthropic", "google", "oteam"].includes(model.toLowerCase())) {
    parts.push(model);
  }
  if (effort) parts.push(effort);
  return parts.join(" · ");
}

export function MobileSessionsTab({
  v1Api,
  searchQuery,
  initialWorkspaceFilter,
  onClearWorkspaceFilter,
  onOpenWorkspace,
  onDetailVisibilityChange,
}: MobileSessionsTabProps) {
  const [overview, setOverview] = useState<LocalSessionsOverview | null>(null);
  const [loading, setLoading] = useState(Boolean(v1Api));
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "running">("all");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<LocalSessionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newWsId, setNewWsId] = useState("");
  const [newProvider, setNewProvider] = useState<LocalSessionProvider>("codex");
  const [newPrompt, setNewPrompt] = useState("");
  const [creating, setCreating] = useState(false);

  const loadOverview = async () => {
    if (!v1Api) return;
    setLoading(true);
    setError("");
    try {
      const data = await v1Api.listLocalSessions(statusFilter);
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能加载工作区会话");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!v1Api) {
      setOverview(null);
      setLoading(false);
      return;
    }
    void loadOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v1Api, statusFilter]);

  useEffect(() => {
    onDetailVisibilityChange?.(Boolean(activeKey));
    return () => onDetailVisibilityChange?.(false);
  }, [activeKey, onDetailVisibilityChange]);

  const loadDetail = async (sessionKey: string) => {
    if (!v1Api) return;
    setDetailLoading(true);
    setDetailError("");
    try {
      const res = await v1Api.getLocalSessionDetail(sessionKey);
      setDetail(res);
      setVisibleCount(PAGE_SIZE);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "加载对话历史失败");
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!v1Api) return;
    let disposed = false;
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        // A completed session disappears from the running filter.
        const data = await v1Api.listLocalSessions(activeKey ? "all" : statusFilter);
        if (disposed) return;
        if (!activeKey || statusFilter === "all") {
          setOverview(data);
          setError("");
        }
        if (activeKey) {
          const session = data.workspaces.flatMap((g) => g.sessions)
            .find((item) => item.session_key === activeKey);
          if (session) {
            setDetail((prev) => prev?.session.session_key === activeKey
              ? { ...prev, session } : prev);
          }
        }
      } catch {
        // Keep the last snapshot during transient disconnects.
      } finally {
        pending = false;
      }
    };
    const timer = window.setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [v1Api, activeKey, statusFilter]);

  const openSession = (session: LocalSessionSummary) => {
    tapHaptic();
    setActiveKey(session.session_key);
    setDetail({ session, messages: [], has_more: false });
    setDraft("");
    void loadDetail(session.session_key);
  };

  const handleSend = async () => {
    if (!v1Api || !activeKey || !draft.trim() || sending) return;
    const prompt = draft.trim();
    setSending(true);
    setDetailError("");
    try {
      const accepted = await v1Api.sendLocalSession({
        session_key: activeKey,
        prompt,
      });
      setDraft("");
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              session: accepted.session,
              messages: [
                ...prev.messages,
                {
                  message_id: `local-${Date.now()}`,
                  role: "user",
                  content: prompt,
                  thinking: "",
                  tool_summary: "",
                  model: "",
                  created_at: Math.floor(Date.now() / 1000),
                },
              ],
            }
          : prev,
      );
      window.setTimeout(() => void loadDetail(accepted.session_key), 1200);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setSending(false);
    }
  };

  const handleCancel = async () => {
    if (!v1Api || !activeKey || cancelling) return;
    setCancelling(true);
    try {
      const updated = await v1Api.cancelLocalSession(activeKey);
      setDetail((prev) => (prev ? { ...prev, session: updated } : prev));
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "中断输出失败");
    } finally {
      setCancelling(false);
    }
  };

  const availableEngines = useMemo<LocalSessionEngineInfo[]>(
    () => (overview?.engines ?? []).filter((e) => e.available && e.can_create),
    [overview?.engines],
  );

  const openCreateModal = (workspaceId?: string) => {
    tapHaptic();
    const fallbackWs =
      workspaceId ||
      initialWorkspaceFilter ||
      overview?.workspaces.find((w) => w.is_registered && w.workspace_id !== "default")
        ?.workspace_id ||
      overview?.workspaces[0]?.workspace_id ||
      "default";
    setNewWsId(fallbackWs);
    setNewProvider(availableEngines[0]?.provider ?? "oteam");
    setNewPrompt("");
    setCreateOpen(true);
  };

  const handleCreate = async () => {
    if (!v1Api || !newWsId || creating) return;
    if (!newPrompt.trim() && newProvider !== "oteam") return;
    setCreating(true);
    try {
      const accepted = await v1Api.createLocalSession({
        provider: newProvider,
        workspace_id: newWsId,
        prompt: newPrompt.trim(),
      });
      setCreateOpen(false);
      setNewPrompt("");
      void loadOverview();
      openSession(accepted.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "新建会话失败");
    } finally {
      setCreating(false);
    }
  };

  const q = searchQuery.trim().toLowerCase();
  const matches = (s: LocalSessionSummary) => {
    if (initialWorkspaceFilter && s.workspace_id !== initialWorkspaceFilter) {
      return false;
    }
    if (!q) return true;
    return `${s.title} ${s.workspace_name} ${s.preview} ${s.model} ${s.branch ?? ""}`
      .toLowerCase()
      .includes(q);
  };

  const filteredRecent = useMemo(
    () => (overview?.recent ?? []).filter(matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overview?.recent, q, initialWorkspaceFilter],
  );

  const filteredWorkspaces = useMemo(() => {
    return (overview?.workspaces ?? [])
      .filter(
        (g) => !initialWorkspaceFilter || g.workspace_id === initialWorkspaceFilter,
      )
      .map((g) => ({
        ...g,
        sessions: g.sessions.filter(matches),
      }))
      .filter((g) => !q || g.sessions.length > 0 || g.workspace_name.toLowerCase().includes(q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview?.workspaces, q, initialWorkspaceFilter]);

  if (!v1Api) {
    return (
      <div className={extra.sectionWrap}>
        <div className={extra.noticeBanner}>
          <Info size={16} />
          <div>
            <strong>账号登录后可汇总本机全部工作区会话</strong>
            <br />
            当前为单机配对码直连模式，仅开放授权的受控审批目标；切换为账号登录后，可按工作区查看并续聊
            Codex、Claude Code、Antigravity 与 Oteam 会话。
          </div>
        </div>
      </div>
    );
  }

  if (activeKey && detail) {
    const sess = detail.session;
    const msgs: LocalSessionMessage[] = detail.messages ?? [];
    const hiddenCount = Math.max(0, msgs.length - visibleCount);
    const shown = hiddenCount > 0 ? msgs.slice(hiddenCount) : msgs;
    const canJumpWs = Boolean(sess.workspace_id && !sess.workspace_id.startsWith("local-"));

    return (
      <div className={shellStyles.detailShell} data-testid="mobile-session-detail">
        <header className={shellStyles.detailHeader}>
          <button
            type="button"
            className={shellStyles.iconBtn}
            aria-label="返回会话列表"
            onClick={() => setActiveKey(null)}
          >
            <ArrowLeft size={20} />
          </button>
          <div className={shellStyles.detailTitleBox}>
            <strong>{sess.title || sess.native_id}</strong>
            <span className={shellStyles.connectionLine} data-online={sess.is_turn_active}>
              {sess.workspace_name}
              {sess.is_turn_active ? " · 运行中" : ""}
              {sess.branch ? ` · ${sess.branch}` : ""}
            </span>
          </div>
          {canJumpWs && (
            <button
              type="button"
              className={extra.inlineBtn}
              data-testid="mobile-session-open-workspace"
              onClick={() => {
                setActiveKey(null);
                onOpenWorkspace(sess.workspace_id);
              }}
            >
              <FolderOpen size={14} />
              工作区
            </button>
          )}
        </header>

        <div className={extra.chatScroll}>
          {detailError && (
            <div className={extra.errorBanner} role="alert">
              <span>{detailError}</span>
              <button
                type="button"
                className={extra.inlineBtn}
                onClick={() => void loadDetail(activeKey)}
              >
                重试
              </button>
            </div>
          )}

          {detailLoading && msgs.length === 0 ? (
            <div className={shellStyles.loadingPane}>加载对话记录…</div>
          ) : (
            <>
              {hiddenCount > 0 && (
                <div style={{ textAlign: "center" }}>
                  <button
                    type="button"
                    className={extra.inlineBtn}
                    onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                  >
                    查看更早的 {hiddenCount} 条消息
                  </button>
                </div>
              )}
              {shown.map((msg) => (
                <div
                  key={msg.message_id}
                  className={extra.turnWrap}
                  data-role={msg.role === "user" ? "user" : "assistant"}
                >
                  {msg.role === "assistant" && (
                    <div
                      className={extra.turnIdentity}
                      data-testid="mobile-turn-identity"
                    >
                      <span>
                        {formatTurnLabel(
                          sess.provider_label,
                          msg.model || sess.model,
                          msg.effort || sess.effort,
                        )}
                      </span>
                    </div>
                  )}
                  <div
                    className={extra.bubble}
                    data-role={msg.role === "user" ? "user" : "assistant"}
                  >
                    {msg.thinking && (
                      <details className={extra.thinkingDetails}>
                        <summary>思考过程</summary>
                        <pre>{msg.thinking}</pre>
                      </details>
                    )}
                    {msg.tool_summary && (
                      <div className={extra.turnIdentity} style={{ marginBottom: 4 }}>
                        <Wrench size={11} />
                        <span>{msg.tool_summary}</span>
                      </div>
                    )}
                    {msg.content}
                  </div>
                </div>
              ))}
              {msgs.length === 0 && !detailLoading && (
                <div className={shellStyles.emptyState}>
                  <MessageSquareText size={26} />
                  <p>输入消息继续此会话</p>
                </div>
              )}
            </>
          )}
        </div>

        <div className={extra.composerBar}>
          <div className={extra.composerMeta}>
            <span>
              {formatTurnLabel(sess.provider_label, sess.model, sess.effort)}
            </span>
            {sess.is_turn_active && sess.can_cancel && (
              <button
                type="button"
                className={extra.dangerSmallBtn}
                disabled={cancelling}
                onClick={() => void handleCancel()}
              >
                <Square size={11} />
                {cancelling ? "正在中断…" : "中断输出"}
              </button>
            )}
          </div>
          <div className={extra.composerRow}>
            <textarea
              rows={1}
              placeholder="输入消息继续此会话…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              type="button"
              className={extra.primarySmallBtn}
              disabled={sending || sess.is_turn_active || !draft.trim()}
              onClick={() => void handleSend()}
              style={{ height: 40, paddingInline: 14 }}
            >
              <Send size={14} />
              发送
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={shellStyles.sectionList} data-testid="mobile-sessions-tab">
      <div className={shellStyles.pillRow} style={{ paddingInline: 0 }}>
        <button
          type="button"
          className={shellStyles.pill}
          data-active={statusFilter === "all" || undefined}
          onClick={() => setStatusFilter("all")}
        >
          全部 {overview ? overview.total_sessions : ""}
        </button>
        <button
          type="button"
          className={shellStyles.pill}
          data-active={statusFilter === "running" || undefined}
          onClick={() => setStatusFilter("running")}
        >
          运行中 {overview?.running_sessions ? overview.running_sessions : ""}
        </button>
        <button
          type="button"
          className={extra.inlineBtn}
          style={{ marginLeft: "auto" }}
          data-testid="mobile-new-session-btn"
          onClick={() => openCreateModal()}
        >
          <Plus size={13} />
          新建会话
        </button>
        <button
          type="button"
          className={extra.inlineBtn}
          aria-label="刷新会话"
          onClick={() => void loadOverview()}
        >
          <RefreshCw size={13} />
        </button>
      </div>

      {initialWorkspaceFilter && (
        <div className={extra.noticeBanner}>
          <Folder size={15} />
          <div style={{ flex: 1 }}>
            当前已按工作区筛选会话
          </div>
          <button
            type="button"
            className={extra.inlineBtn}
            onClick={onClearWorkspaceFilter}
          >
            查看全部
          </button>
        </div>
      )}

      {error && (
        <div className={extra.errorBanner} role="alert">
          <span>{error}</span>
          <button
            type="button"
            className={extra.inlineBtn}
            onClick={() => void loadOverview()}
          >
            重试
          </button>
        </div>
      )}

      {loading && !overview ? (
        <div className={shellStyles.loadingPane}>加载工作区会话…</div>
      ) : (
        <>
          {filteredRecent.length > 0 && (
            <>
              <div className={shellStyles.sectionLabel}>最近</div>
              {filteredRecent.slice(0, 6).map((item) => (
                <button
                  key={item.session_key}
                  type="button"
                  className={shellStyles.sessionRow}
                  onClick={() => openSession(item)}
                >
                  <MessageSquareText size={15} className={shellStyles.mutedIcon} />
                  <span className={shellStyles.sessionTitle}>
                    {item.title || item.native_id}
                  </span>
                  <span className={shellStyles.sessionBadge}>
                    {item.is_turn_active ? "运行中" : formatAge(item.updated_at)}
                  </span>
                </button>
              ))}
            </>
          )}

          <div className={shellStyles.sectionLabel}>工作区</div>
          {filteredWorkspaces.map((ws) => {
            const open = !collapsed.has(ws.workspace_id);
            return (
              <div key={ws.workspace_id} className={shellStyles.folderBlock}>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <button
                    type="button"
                    className={shellStyles.folderRow}
                    style={{ flex: 1 }}
                    onClick={() =>
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (next.has(ws.workspace_id)) next.delete(ws.workspace_id);
                        else next.add(ws.workspace_id);
                        return next;
                      })
                    }
                  >
                    {ws.is_worktree ? (
                      <GitBranch size={15} className={shellStyles.brandIcon} />
                    ) : (
                      <Folder size={16} className={shellStyles.brandIcon} />
                    )}
                    <strong>{ws.workspace_name}</strong>
                    <span className={shellStyles.folderCount}>
                      {ws.sessions.length}
                    </span>
                    {open ? (
                      <ChevronDown size={15} />
                    ) : (
                      <ChevronRight size={15} />
                    )}
                  </button>
                  <button
                    type="button"
                    className={shellStyles.iconBtn}
                    aria-label={`在 ${ws.workspace_name} 新建会话`}
                    onClick={() => openCreateModal(ws.workspace_id)}
                  >
                    <Plus size={16} />
                  </button>
                </div>
                {open &&
                  ws.sessions.map((item) => (
                    <button
                      key={item.session_key}
                      type="button"
                      className={shellStyles.folderChild}
                      onClick={() => openSession(item)}
                    >
                      <span className={shellStyles.childDot} />
                      <span className={shellStyles.sessionTitle}>
                        {item.title || item.native_id}
                      </span>
                      <span className={shellStyles.sessionBadge}>
                        {item.is_turn_active
                          ? "运行中"
                          : formatAge(item.updated_at)}
                      </span>
                    </button>
                  ))}
                {open && ws.sessions.length === 0 && (
                  <p className={shellStyles.emptyInline}>无会话</p>
                )}
              </div>
            );
          })}
        </>
      )}

      {createOpen && (
        <div
          className={shellStyles.sheetBackdrop}
          onClick={() => setCreateOpen(false)}
        >
          <section
            className={shellStyles.moreSheet}
            aria-label="新建工作区会话"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={shellStyles.sheetHeader}>
              <strong>新建会话</strong>
              <button
                type="button"
                className={shellStyles.sheetAction}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </button>
            </div>
            <div className={extra.publishForm}>
              <label className={extra.publishField}>
                <span>工作区</span>
                <select
                  value={newWsId}
                  onChange={(e) => setNewWsId(e.target.value)}
                >
                  {(overview?.workspaces ?? []).map((ws) => (
                    <option key={ws.workspace_id} value={ws.workspace_id}>
                      {ws.workspace_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className={extra.publishField}>
                <span>智能体引擎</span>
                <select
                  value={newProvider}
                  onChange={(e) =>
                    setNewProvider(e.target.value as LocalSessionProvider)
                  }
                >
                  {(availableEngines.length > 0
                    ? availableEngines
                    : overview?.engines ?? []
                  ).map((eng) => (
                    <option key={eng.provider} value={eng.provider}>
                      {eng.label}
                      {eng.default_model ? ` · ${eng.default_model}` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className={extra.publishField}>
                <span>首条消息</span>
                <textarea
                  rows={3}
                  placeholder="输入要让智能体处理的问题或改动…"
                  value={newPrompt}
                  onChange={(e) => setNewPrompt(e.target.value)}
                />
              </label>
              <button
                type="button"
                className={extra.primarySmallBtn}
                disabled={
                  creating || (!newPrompt.trim() && newProvider !== "oteam")
                }
                onClick={() => void handleCreate()}
                style={{ justifyContent: "center", height: 42, fontSize: 14 }}
              >
                {creating ? "正在启动会话…" : "开始会话"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
