import { useMemo } from "react";
import { Dropdown, Modal } from "antd";
import type { MenuProps } from "antd";
import { MoreHorizontal, Plus, Settings2, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import type { BotGroup, WorkspaceBot } from "../../../api/modules/octopBot";
import { GroupCharacter } from "../../OctopBot/BotCharacter";
import { matchesNavQuery } from "../utils/navSessionSearch";
import styles from "../index.module.less";

export interface ChatFreeGroupListProps {
  groups: BotGroup[];
  bots: WorkspaceBot[];
  activeGroupId: string | null;
  searchQuery: string;
  loading?: boolean;
  onSelectGroup: (groupId: string) => void;
  rowsOnly?: boolean;
  onCreateGroup?: () => void;
  onEditGroup: (group: BotGroup) => void;
  onDeleteGroup: (group: BotGroup) => Promise<void>;
}

export default function ChatFreeGroupList({
  rowsOnly = false,
  groups,
  bots,
  activeGroupId,
  searchQuery,
  loading = false,
  onSelectGroup,
  onCreateGroup,
  onEditGroup,
  onDeleteGroup,
}: ChatFreeGroupListProps) {
  const { t } = useTranslation();
  const botById = useMemo(
    () => new Map(bots.map((bot) => [bot.agent_id, bot])),
    [bots],
  );
  const searching = searchQuery.trim().length > 0;

  const filtered = useMemo(() => {
    if (!searching) return groups;
    return groups.filter((group) => {
      const memberNames = group.member_ids
        .map((id) => botById.get(id)?.name ?? id)
        .join(" ");
      return (
        matchesNavQuery(group.name, searchQuery) ||
        matchesNavQuery(memberNames, searchQuery)
      );
    });
  }, [groups, botById, searchQuery, searching]);

  const confirmDelete = (group: BotGroup) => {
    Modal.confirm({
      title: t("chat.deleteGroupTitle", "删除这个 AI 群聊？"),
      content: t("chat.deleteGroupDesc", {
        name: group.name,
        defaultValue:
          "将删除「{{name}}」及群内聊天记录，不影响各个 AI 助手本身。",
      }),
      okText: t("common.delete", "删除"),
      cancelText: t("common.cancel", "取消"),
      okButtonProps: { danger: true },
      onOk: () => onDeleteGroup(group),
    });
  };

  return (
    <div data-testid="chat-free-group-list">
      {!rowsOnly && (
        <div className={styles.sessionCreateRow} style={{ paddingBottom: 6 }}>
          <button
            type="button"
            className={styles.sessionScopeCreate}
            onClick={onCreateGroup}
          >
            <Plus size={14} strokeWidth={2} aria-hidden />
            {t("chat.navCreateGroup", "新建 AI 群聊")}
          </button>
        </div>
      )}

      {loading && groups.length === 0 ? (
        <div className={styles.agentCardSessionsEmpty}>
          {t("common.loading", "加载中…")}
        </div>
      ) : filtered.length === 0 ? (
        searching ? (
          <div className={styles.agentCardSessionsEmpty}>
            {t("chat.noSearchResults", "没有匹配的群聊")}
          </div>
        ) : (
          <div className={styles.sessionEmptyAgents}>
            <p className={styles.sessionEmptyAgentsTitle}>
              {t("chat.navScopeEmptyGroups", "还没有 AI 群聊")}
            </p>
            <p className={styles.sessionEmptyAgentsText}>
              {t(
                "chat.navScopeEmptyGroupsHint",
                "把几位 AI 助手拉进同一个群聊，一起讨论和配合处理问题。",
              )}
            </p>
            <button
              type="button"
              className={styles.sessionEmptyAgentsLink}
              onClick={onCreateGroup}
            >
              {t("chat.navScopeCreateGroup", "新建 AI 群聊")}
            </button>
          </div>
        )
      ) : (
        filtered.map((group) => {
          const isActive = group.group_id === activeGroupId;
          const members = group.member_ids.flatMap((id) => {
            const hit = botById.get(id);
            return hit ? [hit] : [];
          });
          const memberSummary =
            members.map((m) => m.name).join(" · ") ||
            t("octopBot.memberCount", { count: group.member_ids.length });

          const menuItems: MenuProps["items"] = [
            {
              key: "settings",
              label: t("octopBot.groupSettings", "群聊设置"),
              icon: <Settings2 size={14} />,
              onClick: ({ domEvent }) => {
                domEvent.stopPropagation();
                onEditGroup(group);
              },
            },
            {
              key: "delete",
              label: t("common.delete", "删除"),
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: ({ domEvent }) => {
                domEvent.stopPropagation();
                confirmDelete(group);
              },
            },
          ];

          return (
            <div
              key={group.group_id}
              role="button"
              tabIndex={0}
              aria-current={isActive ? "page" : undefined}
              className={cx(
                styles.agentRow,
                isActive && styles.agentCardActive,
              )}
              style={
                isActive
                  ? {
                      padding: "8px 10px",
                      marginBottom: 4,
                      cursor: "pointer",
                    }
                  : undefined
              }
              onClick={() => onSelectGroup(group.group_id)}
              onKeyDown={(e) => {
                if (
                  e.target === e.currentTarget &&
                  (e.key === "Enter" || e.key === " ")
                ) {
                  e.preventDefault();
                  onSelectGroup(group.group_id);
                }
              }}
            >
              <GroupCharacter members={members} size={28} />
              <div className={styles.agentRowInfo}>
                <div className={styles.agentRowNameRow}>
                  <span className={styles.agentRowName}>{group.name}</span>
                  <Dropdown
                    menu={{ items: menuItems }}
                    trigger={["click"]}
                    placement="bottomRight"
                  >
                    <button
                      type="button"
                      className={styles.sessionRowMore}
                      aria-label={t("common.more", "更多")}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <MoreHorizontal size={15} />
                    </button>
                  </Dropdown>
                </div>
                <div className={styles.agentRowDesc}>{memberSummary}</div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
