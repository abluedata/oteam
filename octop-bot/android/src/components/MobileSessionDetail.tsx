import { useState } from "react";
import {
  ArrowLeft,
  FolderOpen,
  MessageSquareText,
  Send,
  Square,
  Wrench,
} from "lucide-react";
import {
  cleanModelName,
  formatTurnIdentity,
} from "@dashboard/pages/Sessions/SessionProviderBadge";
import type {
  LocalSessionDetail,
  LocalSessionEngineInfo,
  LocalSessionMessage,
  LocalSessionProvider,
  LocalSessionSummary,
} from "../api/mobileV1Api";
import shellStyles from "./MobileShell.module.less";
import extra from "./MobileV1Extra.module.less";

const PAGE_SIZE = 40;

function messageLabel(msg: LocalSessionMessage, sess: LocalSessionSummary) {
  const current = !msg.provider || msg.provider === sess.provider;
  return formatTurnIdentity(
    msg.provider ?? sess.provider,
    msg.provider ? undefined : sess.provider_label,
    msg.model || (current ? sess.model : undefined),
    msg.effort || (current ? sess.effort : undefined),
  );
}

interface Props {
  detail: LocalSessionDetail;
  engines: LocalSessionEngineInfo[];
  detailError: string;
  detailLoading: boolean;
  sending: boolean;
  cancelling: boolean;
  draft: string;
  onDraftChange: (draft: string) => void;
  onBack: () => void;
  onOpenWorkspace: (id: string) => void;
  onRetry: () => void;
  onCancel: () => void;
  onSend: (provider: LocalSessionProvider) => void;
}

export function MobileSessionDetail({
  detail,
  engines,
  detailError,
  detailLoading,
  sending,
  cancelling,
  draft,
  onDraftChange,
  onBack,
  onOpenWorkspace,
  onRetry,
  onCancel,
  onSend,
}: Props) {
  const sess = detail.session;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [override, setOverride] = useState<LocalSessionProvider>();
  const available = engines.filter(
    (e) => e.available && e.can_create && e.provider !== "oteam",
  );
  const selectedProvider =
    available.find((e) => e.provider === override)?.provider ?? sess.provider;
  const switching = selectedProvider !== sess.provider;
  const msgs: LocalSessionMessage[] = detail.messages ?? [];
  const hiddenCount = Math.max(0, msgs.length - visibleCount);
  const shown = hiddenCount > 0 ? msgs.slice(hiddenCount) : msgs;
  const canJumpWs = Boolean(
    sess.workspace_id && !sess.workspace_id.startsWith("local-"),
  );

  return (
    <div
      className={shellStyles.detailShell}
      data-testid="mobile-session-detail"
    >
      <header className={shellStyles.detailHeader}>
        <button
          type="button"
          className={shellStyles.iconBtn}
          aria-label="返回会话列表"
          onClick={onBack}
        >
          <ArrowLeft size={20} />
        </button>
        <div className={shellStyles.detailTitleBox}>
          <strong>{sess.title || sess.native_id}</strong>
          <span
            className={shellStyles.connectionLine}
            data-online={sess.is_turn_active}
          >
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
              onBack();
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
            <button type="button" className={extra.inlineBtn} onClick={onRetry}>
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
                    <span>{messageLabel(msg, sess)}</span>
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
                    <div
                      className={extra.turnIdentity}
                      style={{ marginBottom: 4 }}
                    >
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
          {sess.provider !== "oteam" && available.length > 0 ? (
            <select
              aria-label="智能体引擎"
              className={extra.inlineBtn}
              value={selectedProvider}
              disabled={sending || sess.is_turn_active}
              onChange={(e) =>
                setOverride(e.target.value as LocalSessionProvider)
              }
            >
              {!available.some((e) => e.provider === sess.provider) && (
                <option value={sess.provider} disabled>
                  {sess.provider_label}
                </option>
              )}
              {available.map((e) => (
                <option key={e.provider} value={e.provider}>
                  {e.label}
                </option>
              ))}
            </select>
          ) : (
            <span>{sess.provider_label}</span>
          )}
          {!switching && (
            <span>
              {[cleanModelName(sess.model), sess.effort]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
          {sess.is_turn_active && sess.can_cancel && (
            <button
              type="button"
              className={extra.dangerSmallBtn}
              disabled={cancelling}
              onClick={() => void onCancel()}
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
            onChange={(e) => onDraftChange(e.target.value)}
          />
          <button
            type="button"
            className={extra.primarySmallBtn}
            disabled={sending || sess.is_turn_active || !draft.trim()}
            onClick={() => void onSend(selectedProvider)}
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
