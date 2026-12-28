import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Dropdown, Switch } from "antd";
import type { MenuProps } from "antd";
import { useTranslation } from "react-i18next";
import {
  Activity,
  MoreVertical,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  PinOff,
  Pencil,
  Trash2,
  GitFork,
  Link2,
  Share2,
} from "lucide-react";
import { confirmDeleteConversation } from "../utils/deleteConversation";
import type { Session } from "../hooks/useSessions";
import SessionChannelIcon from "./SessionChannelIcon";
import { SharedAgentAvatar } from "./SharedAgentAvatar";
import type { WorkspaceBot } from "../../../api/modules/octopBot/botWorkspace";
import SessionShareMark from "./SessionShareMark";
import TeamChatBadge from "./TeamChatBadge";
import RemoteExpertHint from "./RemoteExpertHint";
import styles from "../index.module.less";
import workspaceStyles from "./ConversationWorkspace.module.less";
import { isImeComposing } from "../../../utils/ime";
import { useCollapseThinking } from "../hooks/useCollapseThinking";

interface ChatTitleBarProps {
  session: Session;
  title: string;
  peer?: string;
  singleConversation?: boolean;
  chiefChat?: boolean;
  expertChat?: boolean;
  chiefBot?: WorkspaceBot;
  onRename: (id: string, name: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onFork: (id: string) => void;
  onDelete: (
    id: string,
    compact: boolean,
  ) => void | Promise<boolean | null | void>;
  /** Owner-only. Opens the read-only share-link dialog. */
  onShare?: () => void;
  onOpenTrajectory?: () => void;
  /** Owner-only, when the expert can be shared with other users. */
  onContribute?: (contributed: boolean) => void;
  forkDisabled?: boolean;
  forkDisabledHint?: string;
  isTeam?: boolean;
  agent?: {
    agent_id?: string;
    color?: string | null;
    icon_name?: string | null;
    icon_url?: string | null;
    bridge?: boolean | null;
    bridge_connection_name?: string | null;
    bridge_connection_icon?: string | null;
  } | null;
  /** Optional trailing actions placed left of the side-panel toggle. */
  extraActions?: ReactNode;
  /** Top-right control, usually the side-panel toggle. */
  sideSlot?: ReactNode;
}

/** A fixed assistant keeps its contact name even when a task updates the thread title. */
export function useConversationTitle(
  threadId: string | null,
  session: Session | null,
  showWelcome: boolean,
  assistantName: string | null,
  assignmentTitle?: string,
  expertOrigin = false,
) {
  const { t } = useTranslation();
  const activeSession = useMemo<Session | null>(() => {
    if (
      !threadId ||
      (assistantName === null &&
        showWelcome &&
        (!session || session.name === "New Chat"))
    )
      return null;
    return (
      session ?? {
        id: threadId,
        name: "New Chat",
        threadId,
        updatedAt: null,
        channelType: "dashboard",
        isActive: true,
        hasActivity: true,
        pinned: false,
      }
    );
  }, [threadId, session, showWelcome, assistantName]);
  const name = activeSession?.name.trim();
  const activeSessionTitle =
    assistantName !== null
      ? session?.assignment
        ? [
            expertOrigin
              ? t("chat.workspace.expertTask", "专家任务")
              : t("chat.workspace.fromChief", "小o 移交"),
            assignmentTitle ? assistantName : null,
            assignmentTitle ||
              (name && name !== "New Chat" ? name : assistantName),
          ]
            .filter(Boolean)
            .join(" · ")
        : assistantName || t("chat.workspace.personalAssistant")
      : !activeSession
      ? null
      : name && name !== "New Chat"
      ? name
      : t("chatWelcome.newChat");
  return { activeSession, activeSessionTitle };
}

export function ConversationHeading({
  title,
  peer,
  isTeam,
}: {
  title: string;
  peer?: string;
  isTeam?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={workspaceStyles.threadHeading}>
      {peer && (
        <small>
          {isTeam
            ? t("chat.navScopeGroups", "群聊")
            : t("chat.workspace.direct", "单聊")}{" "}
          · {peer}
        </small>
      )}
      <h1 className={styles.chatTitleText} title={title}>
        {title}
      </h1>
    </div>
  );
}

export function ChatSidePanelToggle({
  open,
  disabled = false,
  disabledHint,
  onToggle,
}: {
  open: boolean;
  disabled?: boolean;
  disabledHint?: string;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const label = open
    ? t("chat.closeSidePanel", "收起侧栏")
    : t("chat.openSidePanel", "展开侧栏");

  return (
    <span
      className={styles.chatSideToggleWrap}
      title={disabled ? disabledHint : label}
    >
      <button
        type="button"
        className={styles.chatSideToggle}
        onClick={onToggle}
        disabled={disabled}
        aria-label={label}
        aria-expanded={open}
      >
        {open ? (
          <PanelRightClose size={16} strokeWidth={1.8} aria-hidden />
        ) : (
          <PanelRightOpen size={16} strokeWidth={1.8} aria-hidden />
        )}
      </button>
    </span>
  );
}

export default function ChatTitleBar({
  session,
  title,
  peer,
  singleConversation = false,
  chiefChat = false,
  expertChat,
  chiefBot,
  onRename,
  onPin,
  onFork,
  onDelete,
  onShare,
  onOpenTrajectory,
  onContribute,
  forkDisabled,
  forkDisabledHint,
  isTeam = false,
  agent = null,
  extraActions = null,
  sideSlot = null,
}: ChatTitleBarProps) {
  const { t } = useTranslation();
  const [collapseThinking, setCollapseThinking] = useCollapseThinking(isTeam);
  const [isEditing, setIsEditing] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [editValue, setEditValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditing) setEditValue(title);
  }, [title, isEditing]);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  const commitEdit = useCallback(() => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== session.name) {
      onRename(session.id, trimmed);
    } else {
      setEditValue(title);
    }
    setIsEditing(false);
  }, [editValue, session.id, session.name, onRename, title]);

  const owned = session.owned !== false;
  const canShare = Boolean(onShare) && owned;
  const canContribute = !singleConversation && Boolean(onContribute) && owned;
  const menuItems: MenuProps["items"] = useMemo(
    () => [
      {
        key: "collapse-thinking",
        label: t("chat.collapseThinking"),
        title: t("chat.collapseThinkingHint"),
        icon: (
          <Switch
            size="small"
            checked={collapseThinking}
            tabIndex={-1}
            aria-label={t("chat.collapseThinking")}
          />
        ),
        onClick: () => setCollapseThinking(!collapseThinking),
      },
      ...(onOpenTrajectory
        ? [
            {
              key: "trajectory",
              label: t("chat.openTrajectory", "运行轨迹"),
              icon: <Activity size={14} />,
              onClick: onOpenTrajectory,
            },
          ]
        : []),
      ...(!singleConversation || canShare
        ? [{ type: "divider" as const }]
        : []),
      ...(canShare
        ? [
            {
              key: "share",
              label: t("chat.publicShare.action", "分享链接"),
              icon: <Link2 size={14} />,
              onClick: () => onShare?.(),
            },
          ]
        : []),
      ...(canContribute
        ? [
            {
              key: "contribute",
              label: session.contributed
                ? t("chat.uncontribute", "取消共享")
                : t("chat.contribute", "共享会话"),
              icon: <Share2 size={14} />,
              onClick: () => onContribute?.(!session.contributed),
            },
          ]
        : []),
      ...(singleConversation
        ? []
        : [
            {
              key: "pin",
              label: session.pinned
                ? t("chat.unpin", "取消置顶")
                : t("chat.pin", "置顶"),
              icon: session.pinned ? <PinOff size={14} /> : <Pin size={14} />,
              onClick: () => onPin(session.id, !session.pinned),
            },
            {
              key: "fork",
              label: t("chat.fork", "分叉"),
              icon: <GitFork size={14} />,
              disabled: forkDisabled,
              title:
                forkDisabled && forkDisabledHint ? forkDisabledHint : undefined,
              onClick: () => onFork(session.id),
            },
            {
              key: "rename",
              label: t("common.rename"),
              icon: <Pencil size={14} />,
              onClick: () => setIsEditing(true),
            },
            {
              key: "delete",
              label: t("common.delete"),
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: () => {
                confirmDeleteConversation(t, (compact) =>
                  onDelete(session.id, compact),
                );
              },
            },
          ]),
    ],
    [
      singleConversation,
      collapseThinking,
      setCollapseThinking,
      session.id,
      session.pinned,
      onPin,
      onFork,
      onDelete,
      canShare,
      onShare,
      onOpenTrajectory,
      canContribute,
      onContribute,
      session.contributed,
      forkDisabled,
      forkDisabledHint,
      t,
    ],
  );

  return (
    <div className={styles.chatTitleBar}>
      <div className={styles.chatTitleLeft}>
        {chiefChat ? (
          <span role="img" aria-label={title}>
            <SharedAgentAvatar
              bot={chiefBot}
              size={32}
              iconSize={22}
              color={agent?.color}
              iconName={agent?.icon_name}
              iconUrl={agent?.icon_url}
            />
          </span>
        ) : (
          <SessionChannelIcon
            channelType={session.channelType}
            size={13}
            className={styles.chatTitleLeadingIcon}
          />
        )}
        <div className={styles.chatTitleCluster}>
          {isEditing && !singleConversation ? (
            <input
              ref={inputRef}
              className={styles.chatTitleInput}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onBlur={commitEdit}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") commitEdit();
                if (e.key === "Escape") {
                  setEditValue(title);
                  setIsEditing(false);
                }
              }}
            />
          ) : (
            <div className={styles.chatTitleHeading}>
              {chiefChat ? (
                <div className={styles.chiefHeading}>
                  <h1 className={styles.chatTitleText} title={title}>
                    {title}
                  </h1>
                  <small>
                    {expertChat
                      ? t("chat.workspace.directConversation", "单独对话")
                      : t(
                          "chat.chiefSubtitle",
                          "你的协调助手，帮你安排合适的专家并跟进进度",
                        )}
                  </small>
                </div>
              ) : (
                <ConversationHeading
                  title={title}
                  peer={peer}
                  isTeam={isTeam}
                />
              )}
              <SessionShareMark
                contributed={session.contributed}
                owned={session.owned}
              />
              <TeamChatBadge show={isTeam} />
              <RemoteExpertHint agent={agent} />
              {session.pinned && !singleConversation ? (
                <Pin
                  size={13}
                  strokeWidth={2}
                  className={styles.chatTitlePinMark}
                  aria-hidden
                />
              ) : null}
            </div>
          )}
          <div
            className={
              isEditing || moreOpen
                ? `${styles.chatTitleActions} ${styles.chatTitleActionsOpen}`
                : styles.chatTitleActions
            }
          >
            {!singleConversation && (
              <button
                type="button"
                className={styles.chatTitleEditBtn}
                onClick={() => setIsEditing(true)}
                onPointerDown={(event) => {
                  // 避免失焦解除禁用后，同一次点击又重新打开编辑。
                  if (isEditing) event.preventDefault();
                }}
                disabled={isEditing}
                aria-label={t("common.edit")}
                title={t("common.edit")}
              >
                <Pencil size={14} strokeWidth={2} aria-hidden />
              </button>
            )}
            <Dropdown
              menu={{ items: menuItems }}
              trigger={["click"]}
              placement="bottomRight"
              open={moreOpen}
              onOpenChange={setMoreOpen}
            >
              <button
                type="button"
                className={styles.chatTitleEditBtn}
                aria-label={t("common.more", "更多")}
              >
                <MoreVertical size={14} strokeWidth={2} aria-hidden />
              </button>
            </Dropdown>
          </div>
        </div>
      </div>
      {extraActions || sideSlot ? (
        <div
          style={{
            marginInlineStart: "auto",
            display: "inline-flex",
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          {extraActions}
          {sideSlot}
        </div>
      ) : null}
    </div>
  );
}
