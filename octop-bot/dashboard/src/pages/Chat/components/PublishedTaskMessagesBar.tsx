import { explainPersonalStepError } from "./personalStepHelpers";
import { rememberTask } from "./taskReturn";
import styles from "./TaskMessages.module.less";
import { PersonalExecutionProgress } from "./PersonalExecutionProgress";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, Popconfirm, Space, Tooltip, Typography } from "antd";
import {
  ArrowUpRight,
  Check,
  CircleX,
  FileText,
  FolderClosed,
  ListChecks,
  MessageSquare,
  RefreshCw,
  Square,
  Target,
} from "lucide-react";
import { message as antMessage } from "@/utils/antdMessage";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import {
  type LinkedTaskMessage,
  type LinkedTaskPending,
} from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { newId } from "../../../api/modules/remote/types";
import { decisionActions } from "../../Remote/decisionAccess";
import { TaskPanel } from "./TaskPanel";

import { apiErrorMessage } from "../../../utils/apiError";
import chatStyles from "../index.module.less";
import { TaskTopologyProgress } from "./TaskTopologyProgress";
import { stepStatusTone } from "./personalStepHelpers";

export function PublishTaskShortcutBtn({
  disabled,
  compact,
  onClick,
}: {
  disabled?: boolean;
  compact?: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const label = t("chat.publishTask.shortcut", "发布任务");
  return (
    <Tooltip
      title={t("chat.publishTask.tooltip", "发布团队协作任务")}
      mouseEnterDelay={0.4}
    >
      <button
        type="button"
        className={chatStyles.secondaryBtn}
        disabled={disabled}
        aria-label={label}
        data-testid="chat-publish-task-btn"
        style={
          compact
            ? undefined
            : {
                width: "auto",
                padding: "0 10px",
                gap: 4,
                fontSize: 12,
                fontWeight: 500,
              }
        }
        onClick={onClick}
      >
        <Target size={15} />
        {!compact && <span>{label}</span>}
      </button>
    </Tooltip>
  );
}

export function PublishedTaskMessagesBar({
  items,
  loading,
  onRefresh,
  onOpenDetail,
  onOpenThread,
  panel,
  personalSpace = false,
  inline = false,
}: {
  items: LinkedTaskMessage[];
  loading: boolean;
  onRefresh: () => void;
  onOpenThread?: () => void;
  onOpenDetail: (
    groupId: string,
    focusStepId?: string,
    result?: boolean,
  ) => void;
  panel?: { panel?: string; step?: string | null; result: boolean };
  personalSpace?: boolean;
  inline?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  if (!items.length) return null;

  const sendDecision = async (
    item: LinkedTaskMessage,
    kind: string,
    ticket?: LinkedTaskPending,
  ) => {
    const key = `${item.group_id}:${kind}:${ticket?.pending_id ?? ""}`;
    setBusyKey(key);
    try {
      await desktopApi.command({
        target_type: "team_task",
        target_id: item.group_id,
        run_id: item.run_id,
        command_id: newId(),
        kind,
        generation: item.generation,
        requirements_version: item.requirements_version,
        ...(ticket
          ? {
              pending_id: ticket.pending_id,
              revision: ticket.revision,
              seat_id: ticket.seat_id,
            }
          : {}),
      });
      antMessage.success(
        kind === "stop"
          ? t("chat.publishTask.stoppedToast", "已请求叫停")
          : kind === "reject"
          ? t("chat.publishTask.rejectedToast", "已提交驳回")
          : t("chat.publishTask.approvedToast", "已提交批准"),
      );
      onRefresh();
    } catch (err) {
      antMessage.error(
        apiErrorMessage(
          err,
          t("chat.publishTask.actionFailed", "任务操作失败"),
          t,
        ),
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      data-testid="published-task-messages-bar"
      data-inline={inline || undefined}
      className={styles.bar}
    >
      {!inline && (
        <header className={styles.barHeading}>
          <ListChecks size={16} aria-hidden />
          <span>
            {personalSpace
              ? t("chat.publishTask.personal", "小o 任务")
              : t("chat.publishTask.sectionTitle", "本对话的任务")}
          </span>
          <span className={styles.count}>{items.length}</span>
          <Button
            type="text"
            size="small"
            loading={loading}
            icon={<RefreshCw size={13} />}
            onClick={onRefresh}
          >
            {t("chat.publishTask.refresh", "刷新状态")}
          </Button>
        </header>
      )}
      <div className={styles.tasks}>
        {items.map((item) => {
          const actionable = Boolean(item.run_id) && !item.revoked;
          const pending =
            actionable && item.status === "waiting"
              ? item.pending.filter(
                  (ticket) => !item.personal_chat || ticket.kind !== "delivery",
                )
              : [];
          const groupId = encodeURIComponent(item.group_id);
          const boardPath = item.personal_chat
            ? `/octop-bot?space=xiao-o&task=${groupId}`
            : `/octop-bot/groups/${groupId}`;
          const conflicts = !!item.workspace_conflicts?.length && !item.revoked;
          const openBoard = () =>
            navigate(boardPath, { state: { taskOrigin: item.group_id } });
          const openDetail = item.ordinary
            ? openBoard
            : () => onOpenDetail(item.group_id);
          const openResult = item.ordinary
            ? openBoard
            : () => onOpenDetail(item.group_id, undefined, true);
          const detailLabel = t("chat.publishTask.openDetail", "查看进度");
          const originLabel = t("chat.publishTask.origin", "回原对话");
          const boardLabel = t("chat.publishTask.openBoard", "去看板");
          const actions = (
            <div
              className={styles.actions}
              onClick={(e) => e.stopPropagation()}
            >
              {actionable && item.can_stop && (
                <Popconfirm
                  title={t("chat.publishTask.stopConfirmTitle", {
                    title: item.title,
                    defaultValue: `叫停「${item.title}」？`,
                  })}
                  description={t(
                    "chat.publishTask.stopConfirmDesc",
                    "已完成的操作会保留。",
                  )}
                  okText={t("chat.publishTask.confirmStop", "确认叫停")}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void sendDecision(item, "stop")}
                >
                  <Button
                    size="small"
                    danger
                    type="text"
                    icon={<Square size={12} />}
                    loading={busyKey === `${item.group_id}:stop:`}
                  >
                    {t("chat.publishTask.stop", "叫停")}
                  </Button>
                </Popconfirm>
              )}
              {inline && (
                <Button
                  size="small"
                  type="text"
                  loading={loading}
                  title={t("chat.publishTask.refresh", "刷新状态")}
                  aria-label={t("chat.publishTask.refresh", "刷新状态")}
                  icon={<RefreshCw size={13} aria-hidden />}
                  onClick={onRefresh}
                />
              )}
              {!item.ordinary && (
                <Button
                  size="small"
                  type="text"
                  title={detailLabel}
                  aria-label={detailLabel}
                  icon={<FileText size={15} aria-hidden />}
                  onClick={openDetail}
                >
                  <span className={styles.actionLabel}>{detailLabel}</span>
                </Button>
              )}
              {personalSpace ? (
                item.agent_id && (
                  <Button
                    type="text"
                    size="small"
                    title={originLabel}
                    aria-label={originLabel}
                    icon={<MessageSquare size={15} aria-hidden />}
                    onClick={() => {
                      if (location.state?.taskOrigin === item.group_id)
                        navigate(-1);
                      else
                        navigate(
                          `/chat/${encodeURIComponent(
                            item.agent_id ?? "",
                          )}/${encodeURIComponent(item.source_id)}`,
                          { state: { focusTask: item.group_id } },
                        );
                    }}
                  >
                    <span className={styles.actionLabel}>{originLabel}</span>
                  </Button>
                )
              ) : (
                <Button
                  type="text"
                  size="small"
                  title={boardLabel}
                  aria-label={boardLabel}
                  icon={<ArrowUpRight size={15} aria-hidden />}
                  onClick={(e) => {
                    rememberTask(
                      location.key,
                      item.group_id,
                      e.currentTarget.closest("article"),
                      panel,
                    );
                    navigate(boardPath, {
                      state: { taskOrigin: item.group_id },
                    });
                  }}
                >
                  <span className={styles.actionLabel}>{boardLabel}</span>
                </Button>
              )}
            </div>
          );
          const executors = [
            ...new Set(
              item.execution_steps
                ?.filter((step) => step.executor_ack === "responded")
                .map((step) => step.expert_name)
                .filter(Boolean),
            ),
          ];
          const names = executors.length
            ? executors
            : item.selected_experts ?? [];
          const delivery = !item.revoked && item.delivery_status;
          return (
            <article
              key={item.link_id}
              tabIndex={-1}
              data-task-origin={personalSpace ? undefined : item.group_id}
              data-testid={`published-task-card-${item.group_id}`}
              className={styles.card}
              onClick={openDetail}
            >
              <strong title={item.title}>{item.title}</strong>
              <div className={styles.subject}>
                <span
                  className={styles.state}
                  data-tone={
                    item.delivery_error
                      ? "error"
                      : conflicts
                      ? "warning"
                      : stepStatusTone(item.status)
                  }
                >
                  <i />
                  {conflicts
                    ? t("workspaceDelegation.conflicts", "合并有冲突")
                    : t(`remote.status.${item.status}`)}
                </span>
                {delivery && <span>{t("privateHandoff." + delivery)}</span>}
                {!item.revoked && names.length > 0 && (
                  <span>
                    {t(
                      executors.length
                        ? "privateHandoff.executed"
                        : "privateHandoff.selected",
                      {
                        defaultValue: executors.length
                          ? "执行人 {{names}}"
                          : "已选 {{names}}",
                        names: names.join(" / "),
                      },
                    )}
                    {item.selection_reason && (
                      <> · {t("privateHandoff." + item.selection_reason)}</>
                    )}
                  </span>
                )}
                {item.revoked ? (
                  <span>{t("controlledGoal.revoked", "任务授权已撤销")}</span>
                ) : (
                  <>
                    {item.workspace_mounts?.length
                      ? item.workspace_mounts.map((mount) => (
                          <span
                            key={mount.workspace_id}
                            className={styles.folder}
                            title={t(
                              "workspaceDelegation.copy",
                              "任务副本 · {{name}}",
                              {
                                name: mount.alias
                                  ? `${mount.alias} (${mount.name})`
                                  : mount.name,
                              },
                            )}
                          >
                            <FolderClosed size={13} />
                            <span>
                              {mount.name}
                              {mount.mode === "read"
                                ? ` · ${t(
                                    "workspaceDelegation.readOnly",
                                    "只读",
                                  )}`
                                : ""}
                              {mount.conflicts?.length
                                ? ` · ${mount.conflicts.length}`
                                : ""}
                            </span>
                          </span>
                        ))
                      : item.workspace_name && (
                          <span
                            className={styles.folder}
                            title={t(
                              "workspaceDelegation.copy",
                              "任务副本 · {{name}}",
                              { name: item.workspace_name },
                            )}
                          >
                            <FolderClosed size={13} />
                            <span>{item.workspace_name}</span>
                          </span>
                        )}
                    {!item.personal_chat && (
                      <span className={styles.folder}>
                        <FolderClosed size={13} />
                        <span>
                          {item.project_id && item.project_id !== "default"
                            ? item.project_id
                            : t("chat.publishTask.projects", "项目任务")}
                        </span>
                      </span>
                    )}
                    {!item.ordinary && (
                      <TaskTopologyProgress
                        item={item}
                        onSelectStep={(id) => onOpenDetail(item.group_id, id)}
                      />
                    )}
                  </>
                )}
              </div>
              {!item.revoked &&
                item.status === "failed" &&
                item.failure_reason && (
                  <span role="alert">
                    {item.failure_reason === "review_unresolved"
                      ? t("remote.reviewFailed", "独立复核未通过，已阻止交付")
                      : explainPersonalStepError(item.failure_reason, t)}
                  </span>
                )}
              {item.personal_chat ? (
                <PersonalExecutionProgress
                  item={item}
                  onOpenDetail={openDetail}
                  onOpenTask={onOpenDetail}
                  onOpenResult={openResult}
                  onOpenThread={onOpenThread}
                  onRefresh={onRefresh}
                />
              ) : (
                !item.revoked &&
                item.result_excerpt && (
                  <button
                    type="button"
                    className={styles.report}
                    data-tone={stepStatusTone(item.status)}
                    onClick={(e) => {
                      e.stopPropagation();
                      openResult();
                    }}
                    aria-label={t("chat.publishTask.resultLabel", "交付结果")}
                  >
                    <span className={styles.preview}>
                      {item.result_excerpt}
                    </span>
                    <small>
                      {item.status === "completed"
                        ? t(
                            "chat.publishTask.resultDelivered",
                            "执行概要：已生成文本交付并完成验收。",
                          )
                        : t(
                            "chat.publishTask.resultToReview",
                            "执行概要：已生成文本交付，待验收。",
                          )}
                    </small>
                  </button>
                )
              )}
              {actions}
              {pending.map((ticket) => {
                const approveAction = decisionActions[ticket.kind];
                const actionLabel = approveAction
                  ? t(
                      `remote.action.${approveAction}`,
                      t("chat.publishTask.approve", "批准"),
                    )
                  : t("chat.publishTask.pendingKindFallback", "审批事项");
                const ticketBusy =
                  busyKey ===
                    `${item.group_id}:${approveAction ?? ""}:${
                      ticket.pending_id
                    }` ||
                  busyKey === `${item.group_id}:reject:${ticket.pending_id}`;
                return (
                  <div
                    key={`${ticket.pending_id}:${ticket.revision}`}
                    onClick={(e) => e.stopPropagation()}
                    className={styles.ticket}
                    data-tone="warning"
                  >
                    <Typography.Text style={{ fontSize: 12.5, flex: 1 }}>
                      <span className={styles.ticketTag}>{actionLabel}</span>
                      {ticket.summary}
                    </Typography.Text>
                    {ticket.can_act && approveAction && (
                      <Space size={6} wrap>
                        <Popconfirm
                          title={t("chat.publishTask.approveConfirmTitle", {
                            action: actionLabel,
                            defaultValue: `确认执行「${actionLabel}」？`,
                          })}
                          description={
                            ticket.kind === "execution"
                              ? t(
                                  "chat.publishTask.approveExecDesc",
                                  "仅生成本版接口示例，不改动仓库。",
                                )
                              : t(
                                  "chat.publishTask.approveConfirmDesc",
                                  "确认后任务将继续推进下一步。",
                                )
                          }
                          okText={actionLabel}
                          onConfirm={() =>
                            void sendDecision(item, approveAction, ticket)
                          }
                        >
                          <Button
                            type="primary"
                            size="small"
                            icon={<Check size={13} />}
                            disabled={ticketBusy}
                            loading={
                              busyKey ===
                              `${item.group_id}:${approveAction}:${ticket.pending_id}`
                            }
                          >
                            {actionLabel}
                          </Button>
                        </Popconfirm>
                        <Popconfirm
                          title={t(
                            "chat.publishTask.rejectConfirmTitle",
                            "驳回这一版？",
                          )}
                          description={t(
                            "chat.publishTask.rejectConfirmDesc",
                            "本版将停止，发起人需提交新版供确认。",
                          )}
                          okText={t(
                            "chat.publishTask.confirmReject",
                            "确认驳回",
                          )}
                          okButtonProps={{ danger: true }}
                          onConfirm={() =>
                            void sendDecision(item, "reject", ticket)
                          }
                        >
                          <Button
                            danger
                            size="small"
                            className={styles.rejectBtn}
                            icon={<CircleX size={13} />}
                            disabled={ticketBusy}
                            loading={
                              busyKey ===
                              `${item.group_id}:reject:${ticket.pending_id}`
                            }
                          >
                            {t("chat.publishTask.reject", "驳回")}
                          </Button>
                        </Popconfirm>
                      </Space>
                    )}
                  </div>
                );
              })}
            </article>
          );
        })}
      </div>
    </section>
  );
}

export function PublishedTaskDetailDrawer({
  groupId,
  ...props
}: {
  groupId: string | null;
  task?: LinkedTaskMessage | null;
  showResult?: boolean;
  onResultChange?: (value: boolean) => void;
  focusStepId?: string | null;
  overview: AiTeamOverview | null;
  loading: boolean;
  onClose: () => void;
}) {
  return groupId ? (
    <TaskPanel key={groupId} groupId={groupId} {...props} />
  ) : null;
}
