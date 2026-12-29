import { useContext, useState, type ReactNode } from "react";
import { Popover, Tooltip } from "antd";
import {
  CornerUpLeft,
  MessageSquareText,
  MoreHorizontal,
  Search,
  ThumbsUp,
  UserRound,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useTaskQueue } from "../hooks/useTaskQueue";
import type { EmbeddedMessageSlotMeta } from "../ChatRouteContext";
import { primaryExpertOfTask } from "../utils/miraTaskHelpers";
import { handoffMessageId } from "../utils/taskConversations";
import { AssistantQueue, QueueCount } from "./AssistantQueue";
import {
  HandoffReceipts,
  SelectedHandoff,
  useHandoffSelection,
} from "./HandoffSelection";
import styles from "./MiraChromeControls.module.less";

export function MiraLeftHeaderBar({
  tasks,
  showTaskQueue = true,
  searchOpen,
  onToggleSearch,
  profileLabel,
  onOpenProfile,
  onOpenDetail,
  teamBridgeAction,
}: {
  tasks: LinkedTaskMessage[];
  showTaskQueue?: boolean;
  searchOpen: boolean;
  onToggleSearch: () => void;
  profileLabel: string;
  onOpenProfile: () => void;
  onOpenDetail: (groupId: string) => void;
  teamBridgeAction?: ReactNode;
}) {
  const { t } = useTranslation();
  const queue = useTaskQueue(tasks);
  const selectHandoff = useHandoffSelection();
  const selectedRootId = useContext(SelectedHandoff);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const visible = tasks.filter((item) => !item.revoked);
  const isRunning = queue.running > 0;

  return (
    <div className={styles.headerCluster} data-testid="mira-header-actions">
      {showTaskQueue && visible.length > 0 && (
        <Popover
          trigger="click"
          placement="bottomRight"
          align={{ offset: [0, 8] }}
          title={t("mira.taskQueue", "任务队列")}
          open={popoverOpen}
          onOpenChange={setPopoverOpen}
          destroyOnHidden
          content={
            popoverOpen ? (
              <AssistantQueue
                queue={queue}
                selected={selectedRootId}
                onSelect={selectHandoff}
                onDetail={onOpenDetail}
                close={() => setPopoverOpen(false)}
              />
            ) : null
          }
        >
          <button
            type="button"
            className={styles.runningPill}
            data-running={isRunning ? "true" : undefined}
            data-testid="mira-running-tasks-pill"
          >
            <span className={styles.runningDot} aria-hidden />
            <QueueCount queue={queue} />
          </button>
        </Popover>
      )}

      <Tooltip title={t("mira.searchChat", "搜索对话")}>
        <button
          type="button"
          className={styles.iconBtn}
          data-active={searchOpen ? "true" : undefined}
          aria-label={t("mira.searchChat", "搜索对话")}
          onClick={onToggleSearch}
        >
          <Search size={16} />
        </button>
      </Tooltip>

      <Tooltip title={profileLabel}>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={profileLabel}
          onClick={onOpenProfile}
        >
          <UserRound size={16} />
        </button>
      </Tooltip>

      {teamBridgeAction}
    </div>
  );
}

export function MiraInlineSearch({
  open,
  query,
  matchCount,
  onChange,
  onClose,
}: {
  open: boolean;
  query: string;
  matchCount: number;
  onChange: (value: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <div className={styles.inlineSearchBar}>
      <Search size={14} aria-hidden />
      <input
        type="search"
        autoFocus
        value={query}
        placeholder={t("mira.searchPlaceholder", "在当前对话与子任务中搜索…")}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      />
      {query.trim() && (
        <small role="status">
          {matchCount
            ? t("mira.matches", {
                count: matchCount,
                defaultValue: `${matchCount} 处匹配`,
              })
            : t("mira.noMatches", "0 处匹配，未找到对话或子任务")}
        </small>
      )}
      <button
        type="button"
        className={styles.iconBtn}
        style={{ width: 22, height: 22 }}
        aria-label={t("common.close", "关闭")}
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export function MiraBubbleHoverActions({
  meta,
  getTasks,
  onQuote,
  onOpenDetail,
  extra,
}: {
  meta: EmbeddedMessageSlotMeta;
  getTasks: () => LinkedTaskMessage[];
  onQuote: (snippet: string) => void;
  onOpenDetail: (groupId: string) => void;
  extra?: ReactNode;
}) {
  const { t } = useTranslation();
  const selectHandoff = useHandoffSelection();
  const receipts = useContext(HandoffReceipts);
  const user = useCurrentUser();
  const receiptId =
    meta.role === "assistant" && meta.id?.startsWith("handoff:") ? meta.id : "";
  const bound =
    receiptId && receipts?.replyable?.has(receiptId)
      ? receipts.byMessage.get(receiptId)
      : undefined;
  const expert = bound?.selected_expert_ids?.[0];
  const blocked = !!receiptId && (!bound || !expert || !selectHandoff);
  const [liked, setLiked] = useState(false);
  const hasContent = Boolean(meta.content);
  const [choosing, setChoosing] = useState(false);
  const targets = getTasks().filter((item) => {
    if (
      !meta.id ||
      item.revoked ||
      (item.personal_chat && user && item.decider_id !== user.id)
    )
      return false;
    if (meta.role === "user") return item.source_message_id === meta.id;
    return (
      meta.role === "assistant" &&
      item.personal_chat &&
      item.run_id &&
      (item.status === "completed" || item.status === "failed") &&
      handoffMessageId(item) === meta.id
    );
  });
  const openTarget = (item: LinkedTaskMessage) => {
    setChoosing(false);
    const { agentId } = primaryExpertOfTask(item);
    if (agentId !== undefined && selectHandoff)
      selectHandoff(item.group_id, agentId);
    else onOpenDetail(item.group_id);
  };
  const openButton = (
    <button
      type="button"
      title={t("mira.openSubThread", "在右侧打开完整对话")}
      aria-label={t("mira.openSubThread", "在右侧打开完整对话")}
      onClick={targets.length === 1 ? () => openTarget(targets[0]) : undefined}
    >
      <MessageSquareText size={13} />
    </button>
  );

  return (
    <span className={styles.hoverPill}>
      <button
        type="button"
        data-liked={liked ? "true" : undefined}
        title={t("mira.helpful", "标记有帮助")}
        aria-label={t("mira.helpful", "标记有帮助")}
        onClick={() => setLiked((v) => !v)}
      >
        <ThumbsUp size={13} />
      </button>
      {hasContent && (
        <button
          type="button"
          disabled={blocked}
          title={
            blocked
              ? t(
                  "mira.quoteUnavailable",
                  "该回执无法续做，请查看原任务的最新一轮。",
                )
              : t("mira.quoteReply", "引用回复")
          }
          aria-label={t("mira.quoteReply", "引用回复")}
          onClick={() => {
            if (receiptId) {
              if (bound && expert)
                selectHandoff?.(bound.group_id, expert, {
                  link_id: bound.link_id,
                  message_id: receiptId,
                });
              return;
            }
            const snippet = meta.content
              .slice(0, 240)
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 120);
            if (snippet) onQuote(`> ${snippet}\n\n`);
          }}
        >
          <CornerUpLeft size={13} />
        </button>
      )}
      {targets.length > 1 ? (
        <Popover
          trigger="click"
          open={choosing}
          onOpenChange={setChoosing}
          destroyOnHidden
          content={
            <div className={styles.popoverList}>
              {targets.map((item) => (
                <button
                  key={item.group_id}
                  type="button"
                  className={styles.popoverItem}
                  onClick={() => openTarget(item)}
                >
                  <span className={styles.popoverItemBody}>
                    <strong>{item.title}</strong>
                    <small>
                      {primaryExpertOfTask(item).name ||
                        t("mira.teamSummary", "团队汇总")}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          }
        >
          {openButton}
        </Popover>
      ) : targets.length === 1 ? (
        openButton
      ) : null}
      {extra ?? (
        <button
          type="button"
          title={t("common.more", "更多")}
          aria-label={t("common.more", "更多")}
          onClick={() => {
            if (meta.content) void navigator.clipboard?.writeText(meta.content);
          }}
        >
          <MoreHorizontal size={13} />
        </button>
      )}
    </span>
  );
}
