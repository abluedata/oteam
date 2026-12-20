import styles from "./TaskMessages.module.less";
import { PersonalExecutionProgress } from "./PersonalExecutionProgress";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Card,
  Drawer,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  ArrowUpRight,
  Check,
  CircleX,
  CircleCheck,
  FileText,
  FolderClosed,
  ListChecks,
  MessageSquare,
  TriangleAlert,
  RefreshCw,
  Square,
  Target,
} from "lucide-react";
import { message as antMessage } from "@/utils/antdMessage";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import {
  hasExpertThread,
  type LinkedTaskMessage,
  type LinkedTaskPending,
} from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { newId } from "../../../api/modules/remote/types";
import { decisionActions } from "../../Remote/decisionAccess";
import { ControlledGoalDetail } from "../../OctopBot/workspace/ControlledGoalDetail";
import { useIsMobile } from "../../../hooks/useIsMobile";
import { apiErrorMessage } from "../../../utils/apiError";
import { TaskGuidanceInput } from "./TaskGuidanceInput";
import chatStyles from "../index.module.less";

function statusColor(status: string): string {
  if (status === "waiting") return "warning";
  if (status === "running" || status === "accepted") return "processing";
  if (status === "completed") return "success";
  if (status === "failed" || status === "stop_unconfirmed") return "error";
  return "default";
}

/**
 * Composer shortcut button for publishing a task with approval state.
 * Reuses existing Chat `.secondaryBtn` styling — zero stylesheet edits.
 */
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
  personalSpace = false,
}: {
  items: LinkedTaskMessage[];
  loading: boolean;
  onRefresh: () => void;
  onOpenDetail: (groupId: string) => void;
  personalSpace?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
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
    <section data-testid="published-task-messages-bar" className={styles.bar}>
      <header className={styles.barHeading}>
        <ListChecks size={16} aria-hidden />
        <span>
          {personalSpace
            ? t("chat.publishTask.personal", "小 O 任务")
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
          const hasMyPending = pending.some((p) => p.can_act);
          const hasOtherPending = !hasMyPending && pending.length > 0;
          const conflicts = !!item.workspace_conflicts?.length && !item.revoked;
          const foldReport =
            item.personal_chat &&
            (!personalSpace || !!item.workspace_name) &&
            item.execution_steps?.some(hasExpertThread);
          const state = conflicts ? "warning" : statusColor(item.status);
          const detailLabel = t("chat.publishTask.openDetail", "查看详情");
          const originLabel = t("chat.publishTask.origin", "回原对话");
          const boardLabel = t("chat.publishTask.openBoard", "去看板");
          const actions = (
            <div className={styles.actions}>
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
                    type={item.personal_chat ? "text" : "default"}
                    icon={<Square size={12} />}
                    loading={busyKey === `${item.group_id}:stop:`}
                  >
                    {t("chat.publishTask.stop", "叫停")}
                  </Button>
                </Popconfirm>
              )}
              <Button
                size="small"
                type={item.personal_chat ? "text" : "default"}
                title={detailLabel}
                aria-label={detailLabel}
                icon={item.personal_chat && <FileText size={15} aria-hidden />}
                onClick={() => onOpenDetail(item.group_id)}
              >
                <span className={styles.actionLabel}>{detailLabel}</span>
              </Button>
              {personalSpace ? (
                item.agent_id && (
                  <Button
                    type={item.personal_chat ? "text" : "link"}
                    size="small"
                    title={originLabel}
                    aria-label={originLabel}
                    icon={<MessageSquare size={15} aria-hidden />}
                    onClick={() =>
                      navigate(
                        `/chat/${encodeURIComponent(
                          item.agent_id ?? "",
                        )}/${encodeURIComponent(item.source_id)}`,
                      )
                    }
                  >
                    <span className={styles.actionLabel}>{originLabel}</span>
                  </Button>
                )
              ) : (
                <Button
                  type={item.personal_chat ? "text" : "link"}
                  size="small"
                  title={boardLabel}
                  aria-label={boardLabel}
                  icon={<ArrowUpRight size={15} aria-hidden />}
                  onClick={() => navigate(boardPath)}
                >
                  <span className={styles.actionLabel}>{boardLabel}</span>
                </Button>
              )}
            </div>
          );
          return (
            <Card
              key={item.link_id}
              size="small"
              data-testid={`published-task-card-${item.group_id}`}
              className={item.personal_chat ? styles.personalCard : undefined}
              styles={{
                body: {
                  padding: item.personal_chat ? "12px 14px" : "10px 12px",
                },
              }}
            >
              <div className={styles.content}>
                <div className={styles.heading}>
                  <div className={styles.subject}>
                    <strong title={item.title}>{item.title}</strong>
                    {item.personal_chat ? (
                      <span className={styles.state} data-state={state}>
                        {conflicts ? (
                          <TriangleAlert size={14} />
                        ) : item.status === "completed" ? (
                          <CircleCheck size={14} />
                        ) : (
                          <i />
                        )}
                        {conflicts
                          ? t("workspaceDelegation.conflicts", "合并有冲突")
                          : t(`remote.status.${item.status}`)}
                      </span>
                    ) : (
                      <Tag color={state}>
                        {t(`remote.status.${item.status}`)}
                      </Tag>
                    )}
                    {item.workspace_name && !item.revoked && (
                      <span
                        className={styles.folder}
                        title={t(
                          "workspaceDelegation.copy",
                          "任务副本 · {{name}}",
                          { name: item.workspace_name },
                        )}
                      >
                        <FolderClosed size={14} />
                        {item.workspace_name}
                      </span>
                    )}
                    {item.revoked && (
                      <Tag>{t("controlledGoal.revoked", "任务授权已撤销")}</Tag>
                    )}
                    {hasMyPending && (
                      <Tag color="gold">
                        {t("chat.publishTask.waitingForYou", "待你审批")}
                      </Tag>
                    )}
                    {hasOtherPending && (
                      <Tag>
                        {t("chat.publishTask.waitingApproval", "待审批")}
                      </Tag>
                    )}
                    {!personalSpace && !item.personal_chat && (
                      <Tag>{t("chat.publishTask.projects", "项目任务")}</Tag>
                    )}
                    {!item.personal_chat &&
                      item.project_id &&
                      item.project_id !== "default" && (
                        <Tag>{item.project_id}</Tag>
                      )}
                  </div>
                  {item.personal_chat && actions}
                </div>
                {item.personal_chat && !item.revoked && (
                  <PersonalExecutionProgress
                    item={item}
                    report={foldReport ? item.result_excerpt : undefined}
                  />
                )}
                {item.result_excerpt && !item.revoked && !foldReport && (
                  <div
                    className={styles.report}
                    aria-label={t("chat.publishTask.resultLabel", "交付结果")}
                  >
                    <Typography.Paragraph
                      style={{ whiteSpace: "pre-wrap", marginBottom: 4 }}
                    >
                      {item.result_excerpt}
                    </Typography.Paragraph>
                    {!item.personal_chat && (
                      <Typography.Text type="secondary">
                        {item.status === "completed"
                          ? t(
                              "chat.publishTask.resultDelivered",
                              "执行概要：已生成文本交付并完成验收。",
                            )
                          : t(
                              "chat.publishTask.resultToReview",
                              "执行概要：已生成文本交付，待验收。",
                            )}
                      </Typography.Text>
                    )}
                  </div>
                )}
                {!item.personal_chat && actions}
                {item.personal_chat && item.guidance && !item.revoked && (
                  <Typography.Text
                    type="secondary"
                    style={{ overflowWrap: "anywhere" }}
                  >
                    {t("chat.publishTask.latestGuide", "最新引导")} ·{" "}
                    {item.guidance}
                  </Typography.Text>
                )}
                {actionable &&
                  item.personal_chat &&
                  item.can_guide &&
                  ["accepted", "running"].includes(item.status) && (
                    <TaskGuidanceInput
                      key={`${item.run_id}:${item.generation}`}
                      item={item}
                      onRefresh={onRefresh}
                    />
                  )}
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
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                        paddingTop: 6,
                        borderTop: "1px dashed var(--fn-border-primary)",
                      }}
                    >
                      <Typography.Text style={{ fontSize: 12.5, flex: 1 }}>
                        <Tag color="gold" style={{ marginRight: 6 }}>
                          {actionLabel}
                        </Tag>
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
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

export function PublishedTaskDetailDrawer({
  groupId,
  overview,
  loading,
  onClose,
}: {
  groupId: string | null;
  overview: AiTeamOverview | null;
  loading: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  return (
    <Drawer
      open={Boolean(groupId)}
      onClose={onClose}
      width={mobile ? "100%" : 560}
      title={t("chat.publishTask.drawerTitle", "任务详情")}
      destroyOnHidden
    >
      {groupId && overview ? (
        <ControlledGoalDetail
          key={groupId}
          groupId={groupId}
          overview={overview}
        />
      ) : loading ? (
        <div style={{ textAlign: "center", padding: 32 }}>
          <Spin />
        </div>
      ) : null}
    </Drawer>
  );
}
