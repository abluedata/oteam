import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import type {
  AiTeamTaskSummary,
  AiTeamUser,
  TaskSopSummary,
} from "../../../../api/modules/octopBot";
import { runtimeStatusMeta } from "../sopCanvas/SopCanvasNodeCard";
import { taskStatusMeta } from "../../aiTeamUtils";
import styles from "../../AiTeamWorkspace.module.less";
import { BoardCodeBadge, HumanAvatar } from "./DecisionRequestCard";

function TaskSopMiniStrip({ sop }: { sop?: TaskSopSummary | null }) {
  if (!sop) return null;
  return (
    <div className={styles.sopCardMiniStrip} title="点击进入运行态 SOP 画布">
      <span className={`${styles.sopStatusPill} ${styles.sopPillBrand}`}>
        SOP · {sop.sop_name}
      </span>
      {sop.nodes.map((sn) => (
        <span
          key={sn.id}
          title={`${sn.name} · ${runtimeStatusMeta(sn.kind, sn.status).label}`}
          className={`${styles.sopCardMiniNode} ${
            sn.status === "done"
              ? styles.sopCardMiniNodeDone
              : sn.status === "failed"
              ? styles.sopCardMiniNodeFailed
              : sn.status === "waiting" ||
                sn.status === "overridden" ||
                sn.status === "running"
              ? styles.sopCardMiniNodeWaiting
              : ""
          }`}
        >
          {sn.short_name || sn.name.slice(0, 6)}
          {sn.id === sop.active_node_id &&
            ` · ${runtimeStatusMeta(sn.kind, sn.status).label}`}
        </span>
      ))}
      {sop.has_rework && (
        <span className={styles.sopCardMiniLoop}>↺ 含回退环</span>
      )}
    </div>
  );
}

function ControlledTaskCard({
  task,
  onSelectTask,
}: Pick<TaskBoardCardProps, "task" | "onSelectTask">) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={styles.boardCard}
      onClick={() => onSelectTask(task.group_id)}
    >
      <div className={styles.boardCardAccent} />
      <div className={styles.boardCardBody}>
        <div className={styles.boardCardHead}>
          <span className={styles.boardCardTitle}>{task.name}</span>
          <span className={`${styles.statusPill} ${styles.pillBlue}`}>
            {t("controlledGoal.title")}
          </span>
        </div>
      </div>
      <div className={styles.boardCardFoot}>
        <span>
          {t("controlledGoal.decider")} ·{" "}
          {task.approver_name || task.owner_name}
        </span>
        <span className={styles.boardCardEnter}>
          {t("controlledGoal.view")} ›
        </span>
      </div>
    </button>
  );
}

export function PendingCollabTaskCard({
  task,
  myId,
  currentUser,
  confirming,
  onSelectTask,
  onQuickConfirm,
}: {
  task: AiTeamTaskSummary;
  myId: number;
  currentUser: AiTeamUser | null;
  confirming: boolean;
  onSelectTask: (groupId: string) => void;
  onQuickConfirm: (groupId: string) => void;
}) {
  if (task.controlled)
    return <ControlledTaskCard task={task} onSelectTask={onSelectTask} />;
  const creatorName = task.creator_name || task.owner_name;
  const approverName = task.approver_name || task.owner_name;
  const myCol = (task.collaborators ?? []).find((c) => c.user_id === myId);
  const verNum = task.current_version || 1;

  return (
    <div className={styles.boardCardStatic}>
      <div
        className={`${styles.boardCardAccent} ${styles.boardCardAccentAmber}`}
      />
      <div className={styles.boardCardBody}>
        <div className={styles.boardCardHead}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              fontSize: 12.5,
              color: "var(--text-secondary)",
            }}
          >
            <HumanAvatar
              userId={task.creator_user_id ?? task.owner_user_id}
              name={creatorName}
            />
            <span>
              <strong style={{ color: "var(--text-primary)" }}>
                {creatorName}
              </strong>{" "}
              发起 · 请你一起确认（第 {verNum} 版）
            </span>
          </div>
          <span className={`${styles.statusPill} ${styles.pillAmber}`}>
            待处理
          </span>
        </div>
        <div className={styles.decisionQ}>{task.name}</div>
        {task.code_source && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <BoardCodeBadge codeSource={task.code_source} />
          </div>
        )}
        <div className={styles.decisionCtx}>
          你需要重点看：
          {myCol?.focus || currentUser?.responsibility || "核对本岗位相关内容"}
        </div>
        <TaskSopMiniStrip sop={task.sop_summary} />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginTop: "auto",
            paddingTop: 4,
          }}
        >
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.btnSm}`}
            onClick={() => onSelectTask(task.group_id)}
          >
            进入修改方案
          </button>
          <button
            type="button"
            disabled={confirming}
            className={`${styles.btnPrimary} ${styles.btnSm}`}
            onClick={() => onQuickConfirm(task.group_id)}
          >
            <Check size={13} />
            <span>我负责的部分没问题</span>
          </button>
        </div>
      </div>
      <div className={styles.boardCardFoot}>
        <span>最终确认：{approverName}</span>
        <button
          type="button"
          className={styles.linkInlineBtn}
          onClick={() => onSelectTask(task.group_id)}
        >
          看详情 ›
        </button>
      </div>
    </div>
  );
}

export function PendingOwnerWaitingCard({
  task,
  canManageLlm,
  onSelectTask,
}: {
  task: AiTeamTaskSummary;
  canManageLlm: boolean;
  onSelectTask: (groupId: string) => void;
}) {
  if (task.controlled)
    return <ControlledTaskCard task={task} onSelectTask={onSelectTask} />;
  const verNum = task.current_version || 1;
  const stage = task.pipeline_stage;
  const sop = task.sop_summary;
  const active = sop?.nodes.find((n) => n.id === sop.active_node_id);
  const desc =
    stage === "exec_stopped"
      ? `已由${
          task.execution?.stopped_by_name || "成员"
        }停止验收，等你撤回并退回修改`
      : stage === "exec_countdown"
      ? `AI 将在 ${
          task.execution?.countdown_left ?? 8
        } 秒后开始执行，点错可进入立即撤销`
      : task.conflict
      ? `大家意见不一致（${task.conflict.topic}），等你一起选定方案`
      : stage === "need_info"
      ? "AI 需要你补充关键信息后即可出初稿"
      : stage === "paused"
      ? task.current_version > 0
        ? `本轮改稿已暂停（当前第 ${verNum} 版），可进入继续任务或补充修改意见`
        : "任务已暂停，可进入继续任务或补充说明"
      : sop
      ? sop.blocked
        ? sop.blocking_reason || "SOP 流程受阻，请进入画布查看凭据"
        : active
        ? `${active.name} · ${
            runtimeStatusMeta(active.kind, active.status).label
          }`
        : "流程已完成，等待签收"
      : stage === "error"
      ? canManageLlm
        ? `AI 未能生成方案（${
            task.error_message || "请检查模型连接"
          }），点击进入检查或重试`
        : `AI 未能生成方案（${
            task.error_message || "模型连接失败"
          }），请联系管理员检查模型连接，完成后进入重试`
      : `参与人都已确认，第 ${verNum} 版等你验收并保存交付物`;
  const isRed =
    Boolean(sop?.blocked || task.conflict) ||
    stage === "error" ||
    stage === "exec_stopped";

  return (
    <button
      type="button"
      className={styles.boardCard}
      onClick={() => onSelectTask(task.group_id)}
    >
      <div
        className={`${styles.boardCardAccent} ${
          isRed ? styles.boardCardAccentRed : styles.boardCardAccentAmber
        }`}
      />
      <div className={styles.boardCardBody}>
        <div className={styles.boardCardHead}>
          <span className={styles.boardCardTitle}>{task.name}</span>
          <span
            className={`${styles.statusPill} ${
              isRed ? styles.pillRed : styles.pillAmber
            }`}
          >
            待处理
          </span>
        </div>
        <div className={styles.decisionCtx}>{desc}</div>
        <TaskSopMiniStrip sop={task.sop_summary} />
        {task.code_source && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <BoardCodeBadge codeSource={task.code_source} />
          </div>
        )}
      </div>
      <div className={styles.boardCardFoot}>
        <span>最终确认：{task.approver_name || task.owner_name}</span>
        <span className={styles.boardCardEnter}>打开处理 ›</span>
      </div>
    </button>
  );
}

export interface TaskBoardCardProps {
  task: AiTeamTaskSummary;
  selected: boolean;
  findUserName: (uid?: number) => string;
  onSelectTask: (groupId: string) => void;
}

export function TaskBoardCard({
  task,
  selected,
  findUserName,
  onSelectTask,
}: TaskBoardCardProps) {
  if (task.controlled)
    return <ControlledTaskCard task={task} onSelectTask={onSelectTask} />;
  const st = taskStatusMeta(task.pipeline_stage, task);
  const pillCls =
    st.tone === "amber"
      ? styles.pillAmber
      : st.tone === "green"
      ? styles.pillGreen
      : st.tone === "red"
      ? styles.pillRed
      : styles.pillBlue;
  const accentCls =
    st.tone === "amber"
      ? styles.boardCardAccentAmber
      : st.tone === "green"
      ? styles.boardCardAccentGreen
      : st.tone === "red"
      ? styles.boardCardAccentRed
      : "";

  const creatorId = task.creator_user_id ?? task.owner_user_id;
  const creatorName = task.creator_name || task.owner_name;
  const approverId = task.approver_user_id ?? task.owner_user_id;
  const approverName = task.approver_name || task.owner_name;
  const collabs = task.collaborators ?? [];
  const confirmedCnt = collabs.filter((c) => c.status === "confirmed").length;
  const hasDraft = (task.current_version || 0) > 0;
  const isTaskWorking =
    task.pipeline_stage === "planning" ||
    task.pipeline_stage === "executing" ||
    task.pipeline_stage === "checking";
  const refCount = task.referenced_rules_count ?? 0;
  const authorIds = task.applied_author_ids ?? [];

  return (
    <button
      type="button"
      className={`${styles.boardCard} ${
        selected ? styles.boardCardSelected : ""
      }`}
      onClick={() => onSelectTask(task.group_id)}
    >
      <div className={`${styles.boardCardAccent} ${accentCls}`.trim()} />
      <div className={styles.boardCardBody}>
        <div className={styles.boardCardHead}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
            }}
          >
            <HumanAvatar userId={creatorId} name={creatorName} />
            <span className={styles.boardCardTitle}>{task.name}</span>
          </div>
          <div
            style={{
              display: "inline-flex",
              gap: 4,
              alignItems: "center",
              flexShrink: 0,
            }}
          >
            {task.archived_at && (
              <span className={styles.boardMetaChip}>已归档</span>
            )}
            <span className={`${styles.statusPill} ${pillCls}`}>
              {st.label}
            </span>
          </div>
        </div>

        {task.sop_summary ? (
          <TaskSopMiniStrip sop={task.sop_summary} />
        ) : (
          <div className={styles.relayStrip}>
            <span className={`${styles.pipeStep} ${styles.pipeDone}`}>
              <span className={styles.pipeCheck}>✓</span>
              <span>{creatorName}提出</span>
            </span>
            <span className={styles.pipeArrow}>›</span>
            <span
              className={`${styles.pipeStep} ${
                task.pipeline_stage === "paused"
                  ? styles.pipeWarn
                  : hasDraft
                  ? styles.pipeDone
                  : styles.pipeActive
              }`}
            >
              {task.pipeline_stage === "paused" ? (
                hasDraft ? (
                  `本轮改稿已暂停 · 当前第 ${task.current_version} 版`
                ) : (
                  "AI 起草已暂停"
                )
              ) : hasDraft ? (
                <>
                  <span className={styles.pipeCheck}>✓</span>
                  <span>AI 初稿</span>
                </>
              ) : (
                "AI 起草中"
              )}
            </span>
            <span className={styles.pipeArrow}>›</span>
            {collabs.length > 0 && (
              <>
                <span
                  className={`${styles.pipeStep} ${
                    confirmedCnt === collabs.length
                      ? styles.pipeDone
                      : hasDraft &&
                        !isTaskWorking &&
                        task.pipeline_stage !== "paused"
                      ? styles.pipeWarn
                      : ""
                  }`}
                >
                  {confirmedCnt === collabs.length && (
                    <span className={styles.pipeCheck}>✓</span>
                  )}
                  <span>
                    确认 {confirmedCnt}/{collabs.length}
                  </span>
                </span>
                <span className={styles.pipeArrow}>›</span>
              </>
            )}
            <span
              className={`${styles.pipeStep} ${
                task.pipeline_stage === "approved"
                  ? styles.pipeDone
                  : hasDraft &&
                    !isTaskWorking &&
                    task.pipeline_stage !== "paused" &&
                    confirmedCnt === collabs.length &&
                    !task.conflict
                  ? styles.pipeWarn
                  : ""
              }`}
            >
              {task.pipeline_stage === "approved" ? (
                <>
                  <span className={styles.pipeCheck}>✓</span>
                  <span>{approverName}已完成</span>
                </>
              ) : (
                `待${approverName}确认`
              )}
            </span>
          </div>
        )}

        <div className={styles.boardCardMetaRow}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexWrap: "wrap",
              minWidth: 0,
            }}
          >
            <BoardCodeBadge codeSource={task.code_source} />
            {refCount > 0 ? (
              <>
                {authorIds.length > 0 && (
                  <span className={styles.avatarStack}>
                    {authorIds.slice(0, 3).map((aid) => (
                      <HumanAvatar
                        key={aid}
                        userId={aid}
                        name={findUserName(aid)}
                      />
                    ))}
                  </span>
                )}
                <span>参考 {refCount} 条团队要求</span>
              </>
            ) : (
              <span>暂无关联要求</span>
            )}
          </div>
          {collabs.length > 0 && (
            <span className={styles.avatarStack} title="参与人">
              {collabs.map((c) => (
                <HumanAvatar
                  key={c.user_id}
                  userId={c.user_id}
                  name={c.user_name}
                  roleTitle={c.role_title}
                />
              ))}
            </span>
          )}
        </div>
      </div>
      <div className={styles.boardCardFoot}>
        <span>
          {creatorId === approverId
            ? `发起/最终确认：${approverName}`
            : `发起：${creatorName} · 最终确认：${approverName}`}
        </span>
        <span className={styles.boardCardEnter}>
          {task.sop_summary ? "查看画布" : "进入修改"} ›
        </span>
      </div>
    </button>
  );
}
