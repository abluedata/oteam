import { useState } from "react";
import { Popover, Tooltip } from "antd";
import {
  CircleHelp,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  LayoutGrid,
  ListChecks,
  Network,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useAgent } from "../../../context/AgentContext";
import type { OpenDetail } from "./ExpertConversationCard";
import ExpertAgentAvatar from "./ExpertAgentAvatar";
import { useTaskQueue } from "../hooks/useTaskQueue";
import { resolveTaskDeliverables } from "../utils/miraTaskHelpers";
import { AssistantQueue } from "./AssistantQueue";
import styles from "./MiraChromeControls.module.less";

export interface MiraRailLaunchers {
  dockOpen?: boolean;
  onOpenWorkspace?: () => void;
  onOpenBrowser?: () => void;
  onOpenTerminal?: () => void;
  onOpenFiles?: () => void;
  onOpenGit?: () => void;
  modifiedCount?: number;
  onRefreshAll?: () => void;
}

export function MiraRightUtilityRail({
  tasks,
  selectedGroupId,
  onSelectTask,
  onOpenDetail,
  launchers,
}: {
  tasks: LinkedTaskMessage[];
  onSelectTask: (groupId: string, expertId: string) => void;
  onOpenDetail: OpenDetail;
  selectedGroupId?: string;
  launchers?: MiraRailLaunchers;
}) {
  const { t } = useTranslation();
  const { agents } = useAgent();
  const [activeTab, setActiveTab] = useState<
    "agents" | "tools" | "tasks" | null
  >(null);

  const visible = tasks.filter((item) => !item.revoked);
  const selected = visible.find((item) => item.group_id === selectedGroupId);
  const selectedDeliverables = selected
    ? resolveTaskDeliverables(selected)
    : null;
  const hasSelectedDeliverables = Boolean(
    selectedDeliverables?.hasDeliverables,
  );
  const hasFiles = Boolean(
    !selectedGroupId && launchers?.modifiedCount && launchers.onOpenFiles,
  );
  const deliverablesDisabled = !hasSelectedDeliverables && !hasFiles;
  const deliverableBadge =
    selectedDeliverables && selectedDeliverables.mergedCount > 0
      ? selectedDeliverables.mergedCount
      : hasFiles
      ? launchers?.modifiedCount
      : undefined;
  const queue = useTaskQueue(tasks);
  const { completed: completedCount, needsAttention } = queue;
  const count = queue.current.length;

  const rosterAgents = agents
    .filter((a) => a.state === "running" || a.kind === "managed")
    .slice(0, 12);

  return (
    <aside
      className={styles.rightRail}
      aria-label={t("mira.utilityRail", "协作工具")}
      data-testid="mira-right-utility-rail"
    >
      <Popover
        trigger="click"
        placement="leftTop"
        title={t("mira.expertsRoster", "协作专家")}
        open={activeTab === "agents"}
        onOpenChange={(open) => setActiveTab(open ? "agents" : null)}
        destroyOnHidden
        content={
          activeTab === "agents" ? (
            <div className={styles.popoverList}>
              {rosterAgents.length > 0 ? (
                rosterAgents.map((agent) => (
                  <div
                    key={agent.agent_id}
                    className={styles.popoverItem}
                    style={{ cursor: "default" }}
                  >
                    <ExpertAgentAvatar
                      size={24}
                      iconSize={15}
                      color={agent.color}
                      iconName={agent.icon_name}
                      iconUrl={agent.icon_url}
                    />
                    <span className={styles.popoverItemBody}>
                      <strong>{agent.name}</strong>
                      <small>{agent.description || agent.agent_id}</small>
                    </span>
                  </div>
                ))
              ) : (
                <div className={styles.queueEmpty}>
                  {t("mira.noExperts", "暂无可用专家")}
                </div>
              )}
            </div>
          ) : null
        }
      >
        <button
          type="button"
          className={styles.railBtn}
          data-active={activeTab === "agents" ? "true" : undefined}
          title={t("mira.expertsRoster", "协作专家")}
          aria-label={t("mira.expertsRoster", "协作专家")}
        >
          <Network size={17} />
        </button>
      </Popover>

      <Tooltip
        title={
          deliverablesDisabled && selected
            ? t("mira.deliverablesPending", "暂无产出，任务完成后可查看")
            : t("mira.deliverables", "产物")
        }
        placement="left"
      >
        <button
          type="button"
          className={styles.railBtn}
          aria-label={t("mira.deliverables", "产物")}
          disabled={deliverablesDisabled}
          onClick={() => {
            if (selected && hasSelectedDeliverables)
              onOpenDetail(selected.group_id, undefined, true);
            else if (hasFiles) launchers?.onOpenFiles?.();
          }}
        >
          <FileText size={17} />
          {deliverableBadge ? (
            <span className={styles.railBadge}>{deliverableBadge}</span>
          ) : null}
        </button>
      </Tooltip>

      <Popover
        trigger="click"
        placement="left"
        title={t("mira.workbenchTools", "工作台工具")}
        open={activeTab === "tools"}
        onOpenChange={(open) => setActiveTab(open ? "tools" : null)}
        content={
          <div className={styles.popoverList} style={{ width: 210 }}>
            {launchers?.onOpenWorkspace && (
              <button
                type="button"
                className={styles.popoverItem}
                onClick={() => {
                  launchers.onOpenWorkspace?.();
                  setActiveTab(null);
                }}
              >
                <FolderOpen size={15} />
                <span className={styles.popoverItemBody}>
                  <strong>{t("chat.openWorkspace", "工作区")}</strong>
                </span>
              </button>
            )}
            {launchers?.onOpenBrowser && (
              <button
                type="button"
                className={styles.popoverItem}
                onClick={() => {
                  launchers.onOpenBrowser?.();
                  setActiveTab(null);
                }}
              >
                <Globe size={15} />
                <span className={styles.popoverItemBody}>
                  <strong>{t("chat.openBrowser", "浏览器")}</strong>
                </span>
              </button>
            )}
            {launchers?.onOpenTerminal && (
              <button
                type="button"
                className={styles.popoverItem}
                onClick={() => {
                  launchers.onOpenTerminal?.();
                  setActiveTab(null);
                }}
              >
                <Terminal size={15} />
                <span className={styles.popoverItemBody}>
                  <strong>{t("chat.openTerminal", "打开终端")}</strong>
                </span>
              </button>
            )}
            {launchers?.onOpenGit && (
              <button
                type="button"
                className={styles.popoverItem}
                onClick={() => {
                  launchers.onOpenGit?.();
                  setActiveTab(null);
                }}
              >
                <GitBranch size={15} />
                <span className={styles.popoverItemBody}>
                  <strong>Git</strong>
                </span>
              </button>
            )}
          </div>
        }
      >
        <button
          type="button"
          className={styles.railBtn}
          data-active={
            activeTab === "tools" || launchers?.dockOpen ? "true" : undefined
          }
          title={t("mira.workbenchTools", "工作台工具")}
          aria-label={t("mira.workbenchTools", "工作台工具")}
        >
          <LayoutGrid size={17} />
        </button>
      </Popover>

      <Popover
        trigger="click"
        placement="left"
        title={`${t(
          "mira.taskQueue",
          "任务队列",
        )} (${completedCount}/${count})`}
        open={activeTab === "tasks"}
        onOpenChange={(open) => setActiveTab(open ? "tasks" : null)}
        destroyOnHidden
        content={
          activeTab === "tasks" ? (
            <AssistantQueue
              queue={queue}
              selected={selectedGroupId}
              onSelect={onSelectTask}
              onDetail={onOpenDetail}
              close={() => setActiveTab(null)}
            />
          ) : null
        }
      >
        <button
          type="button"
          className={styles.railBtn}
          data-active={activeTab === "tasks" ? "true" : undefined}
          title={t("mira.taskQueue", "任务队列")}
          aria-label={t("mira.taskQueue", "任务队列")}
        >
          <ListChecks size={17} />
          {needsAttention && <span className={styles.railDot} />}
          {count > 0 && (
            <span className={styles.railBadge}>
              {completedCount}/{count}
            </span>
          )}
        </button>
      </Popover>

      <div className={styles.railSpacer} />

      <Tooltip
        title={t("chat.publishTask.refresh", "刷新状态")}
        placement="left"
      >
        <button
          type="button"
          className={styles.railBtn}
          aria-label={t("chat.publishTask.refresh", "刷新状态")}
          onClick={() => launchers?.onRefreshAll?.()}
        >
          <RefreshCw size={16} />
        </button>
      </Tooltip>

      <Popover
        trigger="click"
        placement="leftBottom"
        content={
          <div style={{ maxWidth: 230, fontSize: 12, lineHeight: 1.6 }}>
            <strong>{t("mira.splitHelpTitle", "小o双栏协作")}</strong>
            <div>
              {t(
                "mira.splitHelp",
                "从任务队列打开当前事项，在分栏查看产物和收件人。多人任务先显示团队汇总，可点选专家。分栏模型仅用于下一轮追问，不改变全局设置。归档会在各端隐藏已结束的事项，恢复后可继续。",
              )}
            </div>
          </div>
        }
      >
        <button
          type="button"
          className={styles.railBtn}
          aria-label={t("common.help", "帮助")}
        >
          <CircleHelp size={16} />
        </button>
      </Popover>
    </aside>
  );
}
