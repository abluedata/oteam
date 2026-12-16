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
  RefreshCw,
  Square,
  Target,
} from "lucide-react";
import { message as antMessage } from "@/utils/antdMessage";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import type {
  LinkedTaskMessage,
  LinkedTaskPending,
} from "../../../api/modules/organizationMessages";
import { desktopApi } from "../../../api/modules/remote/desktop";
import { newId } from "../../../api/modules/remote/types";
import { decisionActions } from "../../Remote/decisionAccess";
import { ControlledGoalDetail } from "../../OctopBot/workspace/ControlledGoalDetail";
import { useIsMobile } from "../../../hooks/useIsMobile";
import { apiErrorMessage } from "../../../utils/apiError";
import { TaskGuidanceInput } from "./TaskGuidanceInput";
import styles from "../index.module.less";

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
      title={t("chat.publishTask.tooltip", "在此对话中发布任务")}
      mouseEnterDelay={0.4}
    >
      <button
        type="button"
        className={styles.secondaryBtn}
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
    <div
      data-testid="published-task-messages-bar"
      style={{
        width: "100%",
        maxWidth: 820,
        margin: "8px auto 0",
        padding: "0 16px",
      }}
    >
      <Space direction="vertical" size={8} style={{ width: "100%" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Space size={6}>
            <Target size={14} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("chat.publishTask.sectionTitle", "已发布任务")}
            </Typography.Text>
          </Space>
          <Button
            type="text"
            size="small"
            loading={loading}
            icon={<RefreshCw size={12} />}
            onClick={onRefresh}
          >
            {t("chat.publishTask.refresh", "刷新状态")}
          </Button>
        </div>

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
            : `/team-tasks/${groupId}`;
          const hasMyPending = pending.some((p) => p.can_act);
          const hasOtherPending = !hasMyPending && pending.length > 0;
          return (
            <Card
              key={item.link_id}
              size="small"
              data-testid={`published-task-card-${item.group_id}`}
              styles={{ body: { padding: "10px 12px" } }}
            >
              <Space direction="vertical" size={8} style={{ width: "100%" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <Space size={6} wrap>
                    <Typography.Text strong>{item.title}</Typography.Text>
                    <Tag color={statusColor(item.status)}>
                      {t(`remote.status.${item.status}`)}
                    </Tag>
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
                    {item.personal_chat
                      ? !personalSpace && (
                          <Tag>
                            {t("chat.publishTask.personal", "小 O 任务")}
                          </Tag>
                        )
                      : item.project_id &&
                        item.project_id !== "default" && (
                          <Tag>{item.project_id}</Tag>
                        )}
                  </Space>
                  {item.personal_chat && !item.revoked && (
                    <PersonalExecutionProgress item={item} />
                  )}
                  {item.result_excerpt && !item.revoked && (
                    <div
                      style={{ width: "100%", overflowWrap: "anywhere" }}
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

                  <Space size={4} wrap>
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
                          icon={<Square size={12} />}
                          loading={busyKey === `${item.group_id}:stop:`}
                        >
                          {t("chat.publishTask.stop", "叫停")}
                        </Button>
                      </Popconfirm>
                    )}
                    <Button
                      size="small"
                      onClick={() => onOpenDetail(item.group_id)}
                    >
                      {t("chat.publishTask.openDetail", "查看详情")}
                    </Button>
                    {personalSpace ? (
                      item.agent_id && (
                        <Button
                          type="link"
                          size="small"
                          onClick={() =>
                            navigate(
                              `/chat/${encodeURIComponent(
                                item.agent_id ?? "",
                              )}/${encodeURIComponent(item.source_id)}`,
                            )
                          }
                        >
                          {t("chat.publishTask.origin", "回原对话")}
                        </Button>
                      )
                    ) : (
                      <Button
                        type="link"
                        size="small"
                        icon={<ArrowUpRight size={13} />}
                        onClick={() => navigate(boardPath)}
                      >
                        {t("chat.publishTask.openBoard", "去看板")}
                      </Button>
                    )}
                  </Space>
                </div>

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
              </Space>
            </Card>
          );
        })}
      </Space>
    </div>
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
          onBack={onClose}
        />
      ) : loading ? (
        <div style={{ textAlign: "center", padding: 32 }}>
          <Spin />
        </div>
      ) : null}
    </Drawer>
  );
}
