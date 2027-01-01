import { AlertCircle, Pause, RefreshCw, Shield, X } from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
  AiTeamHumanRequest,
  AiTeamRequirement,
  AiTeamTaskSummary,
} from "../../../../api/modules/octopBot";
import { DecisionRequestCard, HumanAvatar } from "../TaskBoardView";
import styles from "../../AiTeamWorkspace.module.less";

export interface TaskExecutionGuardBannersProps {
  activeGroup: AiTeamTaskSummary | null;
  stage: string | undefined;
  countdownLeft: number;
  onStartExecNow: () => Promise<void>;
  onCancelExecCountdown: () => Promise<void>;
  onEmergencyStopExec: () => Promise<void>;
  onRollbackExec: () => Promise<void>;
}

export function TaskExecutionGuardBanners({
  activeGroup,
  stage,
  countdownLeft,
  onStartExecNow,
  onCancelExecCountdown,
  onEmergencyStopExec,
  onRollbackExec,
}: TaskExecutionGuardBannersProps) {
  if (!activeGroup) return null;

  return (
    <>
      {stage === "exec_countdown" && (
        <div className={styles.execGuardBanner}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={styles.countdownPill}>
              {Math.max(0, countdownLeft)}
            </span>
            <span>
              {countdownLeft > 0 ? (
                <>
                  <strong>秒后核对并保存验收结果</strong>
                  （点错可随时撤销，不会改动任何外部数据）
                </>
              ) : (
                <strong>倒计时结束，正在确认执行状态…</strong>
              )}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              disabled={countdownLeft <= 0}
              className={`${styles.btnSecondary} ${styles.btnSm}`}
              onClick={() => void onStartExecNow()}
            >
              立即开始
            </button>
            <button
              type="button"
              disabled={countdownLeft <= 0}
              className={`${styles.btnDanger} ${styles.btnSm}`}
              onClick={() => void onCancelExecCountdown()}
            >
              撤销审批
            </button>
          </div>
        </div>
      )}

      {stage === "executing_actions" && activeGroup.execution && (
        <div className={`${styles.execGuardBanner} ${styles.execGuardRunning}`}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className={`${styles.statusPill} ${styles.pillBlue}`}>
              执行中{" "}
              {Math.min(
                (activeGroup.execution.current_step_idx ?? 0) + 1,
                activeGroup.execution.steps.length,
              )}
              /{activeGroup.execution.steps.length}
            </span>
            <span>
              {activeGroup.execution.steps[
                activeGroup.execution.current_step_idx ?? 0
              ]?.label
                ? `正在执行「${
                    activeGroup.execution.steps[
                      activeGroup.execution.current_step_idx ?? 0
                    ].label
                  }」，发现问题可随时紧急叫停`
                : "正在核对并保存验收结果，发现问题可随时紧急叫停"}
            </span>
          </div>
          <button
            type="button"
            className={`${styles.btnDanger} ${styles.btnSm}`}
            onClick={() => void onEmergencyStopExec()}
          >
            紧急停止
          </button>
        </div>
      )}

      {stage === "exec_stopped" && activeGroup.execution && (
        <div className={`${styles.execGuardBanner} ${styles.execGuardStopped}`}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertCircle size={15} color="var(--accent-red)" />
            <span>
              <strong>
                已由 {activeGroup.execution.stopped_by_name || "成员"} 紧急停止
              </strong>
              {activeGroup.execution.steps.some(
                (s) => s.status === "done" && !s.reversible,
              )
                ? "，后续步骤已拦截，含需手动处理的已完成项"
                : "，未执行步骤已全部拦截"}
            </span>
          </div>
          <button
            type="button"
            className={`${styles.btnPrimary} ${styles.btnSm}`}
            onClick={() => void onRollbackExec()}
          >
            {activeGroup.execution.steps.some(
              (s) => s.status === "done" && !s.reversible,
            )
              ? "撤回可恢复操作并退回修改"
              : "撤回已做操作并退回修改"}
          </button>
        </div>
      )}
    </>
  );
}

export interface TaskContextAndStaleBannersProps {
  activeGroup: AiTeamTaskSummary | null;
  stage: string | undefined;
  groupCitations: AiTeamGroupCitation[];
  staleReqs: AiTeamRequirement[];
  onOpenCiteDrawer: (msgPk: number) => void;
  onDetachRequirement: (reqId: string) => Promise<void>;
  onSyncStaleRequirement: (reqId: string) => Promise<void>;
}

export function TaskContextAndStaleBanners({
  activeGroup,
  stage,
  groupCitations,
  staleReqs,
  onOpenCiteDrawer,
  onDetachRequirement,
  onSyncStaleRequirement,
}: TaskContextAndStaleBannersProps) {
  if (!activeGroup) return null;

  return (
    <>
      {groupCitations.length > 0 && (
        <div className={styles.contextStrip}>
          <span className={styles.stripLabel}>
            <Shield size={13} />
            <span>已自动参考：</span>
          </span>
          {groupCitations.map((c) => (
            <div key={c.msg_pk} className={styles.provChip}>
              <button
                type="button"
                className={styles.provChipInner}
                onClick={() => onOpenCiteDrawer(c.msg_pk)}
              >
                <HumanAvatar name={c.owner_name} />
                <span>
                  {c.owner_name}：{c.quote_excerpt.slice(0, 22)}
                  {c.quote_excerpt.length > 22 ? "…" : ""}
                </span>
              </button>
              {c.requirement_id && (
                <button
                  type="button"
                  className={styles.chipCloseBtn}
                  title="本次任务不再参考这条要求"
                  onClick={() => void onDetachRequirement(c.requirement_id)}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {stage !== "approved" &&
        staleReqs.map((req) => (
          <div key={req.req_id} className={styles.staleSyncBanner}>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <HumanAvatar
                userId={req.confirmed_by}
                name={req.confirmed_by_name}
              />
              <span>
                <strong>{req.confirmed_by_name}</strong> 刚刚更新了团队要求「
                {req.title}」：{req.statement}
              </span>
            </div>
            <button
              type="button"
              className={styles.btnAmber}
              onClick={() => void onSyncStaleRequirement(req.req_id)}
            >
              按新要求自动改一版
            </button>
          </div>
        ))}
    </>
  );
}

export interface TaskTimelineStatusCardsProps {
  activeGroup: AiTeamTaskSummary;
  stage: string | undefined;
  currentUserId: number;
  curVer: AiTeamDeliverableVersion | null;
  rightCollapsed: boolean;
  canManage: boolean;
  canManageLlm: boolean;
  canSaveAsRule: boolean;
  taskPendingReqs: AiTeamHumanRequest[];
  onResolveConflict: (chosenOption: string) => Promise<void>;
  onReplyHumanRequest: (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => Promise<void>;
  onOpenLlmConfig: () => void;
  onRetryTask: () => Promise<void>;
}

export function TaskTimelineStatusCards({
  activeGroup,
  stage,
  currentUserId,
  curVer,
  rightCollapsed,
  canManage,
  canManageLlm,
  canSaveAsRule,
  taskPendingReqs,
  onResolveConflict,
  onReplyHumanRequest,
  onOpenLlmConfig,
  onRetryTask,
}: TaskTimelineStatusCardsProps) {
  return (
    <>
      {activeGroup.conflict && (
        <div className={styles.conflictCard}>
          <div className={styles.conflictCardAccent} />
          <div className={styles.boardCardBody}>
            <div className={styles.boardCardHead}>
              <span
                className={styles.boardCardTitle}
                style={{
                  color: "var(--accent-red)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <AlertCircle size={15} />
                <span>意见不一致，需要统一：{activeGroup.conflict.topic}</span>
              </span>
              <span className={`${styles.statusPill} ${styles.pillRed}`}>
                先统一再改
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 8,
              }}
            >
              {activeGroup.conflict.sides.map((side, idx) => (
                <div key={idx} className={styles.conflictSide}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      marginBottom: 4,
                      fontWeight: 700,
                    }}
                  >
                    <HumanAvatar userId={side.user_id} name={side.user_name} />
                    <span>
                      {side.user_name}
                      {side.role_title ? `（${side.role_title}）` : ""}
                    </span>
                  </div>
                  <div style={{ color: "var(--text-secondary)" }}>
                    {side.stance}
                  </div>
                </div>
              ))}
            </div>

            {activeGroup.conflict.ai_suggestion && (
              <div
                style={{
                  fontSize: 12.5,
                  color: "var(--text-secondary)",
                  padding: "6px 10px",
                  borderRadius: 8,
                  background: "var(--accent-amber-bg)",
                }}
              >
                <strong style={{ color: "var(--accent-amber)" }}>
                  AI 折中建议：
                </strong>
                {activeGroup.conflict.ai_suggestion}
              </div>
            )}

            <div className={styles.decisionOpts}>
              {activeGroup.conflict.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={styles.decisionOptBtn}
                  onClick={() => void onResolveConflict(opt)}
                >
                  <span>{opt}</span>
                  <span
                    style={{
                      fontSize: 11.5,
                      color: "var(--accent-blue)",
                      fontWeight: 600,
                    }}
                  >
                    按这个方案改
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {taskPendingReqs.map((req) =>
        req.target_user_id === currentUserId ? (
          <DecisionRequestCard
            key={req.request_id}
            req={req}
            inFeed
            canSaveAsRule={canSaveAsRule}
            onReply={onReplyHumanRequest}
          />
        ) : (
          <div
            key={req.request_id}
            className={styles.boardCardStatic}
            style={{ maxWidth: 640 }}
          >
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
                    userId={req.target_user_id}
                    name={req.target_user_name}
                  />
                  <span>
                    等待{" "}
                    <strong style={{ color: "var(--text-primary)" }}>
                      {req.target_user_name}
                      {req.target_role_title
                        ? `（${req.target_role_title}）`
                        : ""}
                    </strong>{" "}
                    确认
                  </span>
                </div>
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                {req.question}
              </div>
            </div>
          </div>
        ),
      )}

      {stage === "paused" && !activeGroup?.sop_summary && !rightCollapsed && (
        <div
          className={`${styles.bubble} ${styles.bubblePaused}`}
          style={{ maxWidth: 640 }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: "var(--accent-amber)",
              fontWeight: 600,
            }}
          >
            <Pause size={15} />
            <span>任务已暂停</span>
          </div>
          <div
            style={{
              fontSize: 12.5,
              color: "var(--text-secondary)",
              marginTop: 6,
            }}
          >
            {curVer
              ? `当前仍显示第 ${curVer.version} 版。继续任务将按原要求重新生成新版；也可以补充修改意见后再生成。`
              : "继续任务将按原要求重新生成；也可以在下方补充说明后再生成。"}
          </div>
        </div>
      )}

      {stage === "error" && !activeGroup?.sop_summary && (
        <div
          className={`${styles.bubble} ${styles.bubbleHalt}`}
          style={{ maxWidth: 640 }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              color: "var(--accent-red)",
              fontWeight: 600,
            }}
          >
            <AlertCircle size={15} />
            <span>
              AI 没能完成：
              {activeGroup.error_message ||
                "模型执行失败，请检查模型配置后重试"}
            </span>
          </div>
          {!canManageLlm && (
            <div
              style={{
                fontSize: 12.5,
                color: "var(--text-secondary)",
                marginTop: 6,
              }}
            >
              {canManage
                ? "请联系管理员检查模型配置，完成后点「重试」"
                : "请联系管理员检查模型配置，完成后请任务创建人或验收人重试"}
            </div>
          )}
          {(canManage || canManageLlm) && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                marginTop: 8,
              }}
            >
              {canManageLlm && (
                <button
                  type="button"
                  className={`${styles.btnSecondary} ${styles.btnSm}`}
                  onClick={onOpenLlmConfig}
                >
                  检查模型配置
                </button>
              )}
              {canManage && (
                <button
                  type="button"
                  className={`${styles.btnSecondary} ${styles.btnSm}`}
                  style={{
                    borderColor: "var(--accent-red)",
                    color: "var(--accent-red)",
                  }}
                  onClick={() => void onRetryTask()}
                >
                  <RefreshCw size={13} />
                  <span>重试</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
