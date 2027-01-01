import { useState } from "react";
import {
  Check,
  PanelRightOpen,
  Pause,
  Pencil,
  Play,
  Sparkles,
} from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
  AiTeamHumanRequest,
  AiTeamPipelineRole,
  AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import type { ToastFn } from "../TeamAndRoleModals";
import {
  DeliverableDraftPreview,
  WorkspaceFilesStrip,
  type LiveExecutionActivity,
  type LiveToolActivityItem,
} from "./DeliverableDraftPreview";
import {
  DeliverableMarkdown,
  DeliverableMarkdownDiff,
} from "./DeliverableMarkdown";
import { RightDockHeaderBar, type RightDockTabId } from "./RightDockHeaderBar";
import { HumanAvatar } from "./TaskBoardView";
import type { CodeReviewAction } from "./CodeReviewNotes";
import { TaskWorkspacePanel } from "./TaskWorkspacePanel";
import { useRightPanelMaximize } from "./useRightPanelMaximize";
import styles from "../AiTeamWorkspace.module.less";

export type { LiveExecutionActivity, LiveToolActivityItem };

export interface DeliverableRightPanelProps {
  codeReview?: CodeReviewAction;
  currentUserId: number;
  currentUserDisplayName: string;
  activeTeamId?: string | null;
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  versions: AiTeamDeliverableVersion[];
  curVer: AiTeamDeliverableVersion | null;
  prevVer: AiTeamDeliverableVersion | null;
  isLatestVersion: boolean;
  isTaskApprover: boolean;
  rightCollapsed: boolean;
  rightDockTab?: RightDockTabId;
  workspaceTabOpen?: boolean;
  workspaceFilePath?: string | null;
  workspaceFileSeq?: number;
  docMode: "doc" | "diff";
  onlyChanges: boolean;
  resizing: boolean;
  approving?: boolean;
  pausingTask?: boolean;
  resumingTask?: boolean;
  streamingDraft?: string;
  streamingDraftRoleName?: string;
  streamingDraftComplete?: boolean;
  liveActivity?: LiveExecutionActivity | null;
  countdownLeft: number;
  groupCitations: AiTeamGroupCitation[];
  staleReqSet: Set<string>;
  humanRequests: AiTeamHumanRequest[];
  onToggleRightCollapsed: (next?: boolean) => void;
  onSelectRightDockTab?: (tab: RightDockTabId) => void;
  onCloseWorkspaceTab?: () => void;
  onSelectVersion: (v: number | null) => void;
  onChangeDocMode: (mode: "doc" | "diff") => void;
  onToggleOnlyChanges: () => void;
  onSetResizing: (next: boolean) => void;
  onResetWidth: () => void;
  onOpenManualEdit: () => void;
  onOpenCiteDrawer: (msgPk: number) => void;
  onOpenTaskFile?: (path?: string | null) => void;
  onConfirmCollaborator: () => Promise<void>;
  onRequestApprove: () => void;
  onPauseTask?: () => Promise<void>;
  onResumeTask?: () => Promise<void>;
  onStartExecNow: () => Promise<void>;
  onCancelExecCountdown: () => Promise<void>;
  onEmergencyStopExec: () => Promise<void>;
  onRollbackExec: () => Promise<void>;
  toast: ToastFn;
}

export function DeliverableRightPanel({
  codeReview,
  currentUserId,
  currentUserDisplayName,
  activeTeamId,
  activeGroup,
  activeRoles,
  versions,
  curVer,
  prevVer,
  isLatestVersion,
  isTaskApprover,
  rightCollapsed,
  rightDockTab = "deliverable",
  workspaceTabOpen = false,
  workspaceFilePath = null,
  workspaceFileSeq = 0,
  docMode,
  onlyChanges,
  resizing,
  approving = false,
  pausingTask = false,
  resumingTask = false,
  streamingDraft = "",
  streamingDraftRoleName,
  streamingDraftComplete = false,
  liveActivity = null,
  countdownLeft,
  groupCitations,
  staleReqSet,
  humanRequests,
  onToggleRightCollapsed,
  onSelectRightDockTab,
  onCloseWorkspaceTab,
  onSelectVersion,
  onChangeDocMode,
  onToggleOnlyChanges,
  onSetResizing,
  onResetWidth,
  onOpenManualEdit,
  onOpenCiteDrawer,
  onOpenTaskFile,
  onConfirmCollaborator,
  onRequestApprove,
  onPauseTask,
  onResumeTask,
  onStartExecNow,
  onCancelExecCountdown,
  onEmergencyStopExec,
  onRollbackExec,
  toast,
}: DeliverableRightPanelProps) {
  const [copied, setCopied] = useState(false);
  const [signingOff, setSigningOff] = useState(false);
  const [wsRefreshSeq, setWsRefreshSeq] = useState(0);
  const [maximized, setMaximized] = useRightPanelMaximize(
    activeGroup?.group_id,
    rightCollapsed,
  );

  const handleCopyDoc = async () => {
    if (!curVer) return;
    try {
      await navigator.clipboard?.writeText(curVer.content_md || "");
      setCopied(true);
      toast(`已复制第 ${curVer.version} 版内容`, "success");
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast("复制失败，请使用导出 .md", "warn");
    }
  };

  if (rightCollapsed) {
    return (
      <div
        className={styles.rightCollapsedRail}
        title="展开成果审阅（Alt+]）"
        onClick={() => onToggleRightCollapsed(false)}
      >
        <PanelRightOpen size={16} />
        <span className={styles.railVer}>
          {curVer ? `第${curVer.version}版` : "成果"}
        </span>
        <span className={styles.railLabel}>展开成果审阅</span>
      </div>
    );
  }

  const stage = activeGroup?.pipeline_stage;
  const isWorking =
    !activeGroup?.sop_summary &&
    (stage === "planning" || stage === "executing" || stage === "checking");
  const approverName =
    activeGroup?.approver_name || activeGroup?.owner_name || "负责人";
  const collabs = activeGroup?.collaborators ?? [];
  const unconfirmedCollabs = collabs.filter((c) => c.status !== "confirmed");
  const pendingReqs = humanRequests.filter(
    (r) => r.group_id === activeGroup?.group_id && r.status === "pending",
  );
  const myCollab = collabs.find((c) => c.user_id === currentUserId);
  const effectiveDocMode = docMode === "diff" && prevVer ? "diff" : "doc";

  const showingWorkspace = workspaceTabOpen && rightDockTab === "workspace";
  const showActions = !showingWorkspace && !activeGroup?.sop_summary;

  return (
    <>
      {maximized && (
        <div
          className={styles.rightMaxBackdrop}
          onClick={() => setMaximized(false)}
          aria-hidden
        />
      )}
      <aside
        className={`${styles.rightCol} ${
          maximized ? styles.rightColMaximized : ""
        }`}
      >
        {!maximized && (
          <div
            className={`${styles.colResizer} ${
              resizing ? styles.colResizerActive : ""
            }`}
            title="拖拽调整宽度，双击恢复默认"
            onPointerDown={(e) => {
              e.preventDefault();
              onSetResizing(true);
            }}
            onDoubleClick={onResetWidth}
          />
        )}

        <RightDockHeaderBar
          activeGroup={activeGroup}
          versions={versions}
          curVer={curVer}
          prevVer={prevVer}
          isWorking={isWorking}
          effectiveDocMode={effectiveDocMode}
          copied={copied}
          rightDockTab={showingWorkspace ? "workspace" : "deliverable"}
          workspaceTabOpen={workspaceTabOpen}
          maximized={maximized}
          onSelectTab={(tab) => onSelectRightDockTab?.(tab)}
          onOpenWorkspace={() => onOpenTaskFile?.(null)}
          onCloseWorkspace={() => {
            setMaximized(false);
            onCloseWorkspaceTab?.();
          }}
          onRefreshWorkspace={() => setWsRefreshSeq((n) => n + 1)}
          onToggleMaximized={() => setMaximized((prev) => !prev)}
          onSelectVersion={onSelectVersion}
          onChangeDocMode={onChangeDocMode}
          onCopyDoc={() => void handleCopyDoc()}
          onCollapseRight={() => onToggleRightCollapsed(true)}
        />

        {workspaceTabOpen && activeGroup && (
          <TaskWorkspacePanel
            codeReview={codeReview}
            groupId={activeGroup.group_id}
            teamId={activeTeamId}
            visible={showingWorkspace}
            requestedPath={workspaceFilePath}
            requestSeq={workspaceFileSeq}
            refreshSeq={wsRefreshSeq}
            toast={toast}
          />
        )}

        {/* Right Panel Body */}
        <div
          className={styles.rightBody}
          style={showingWorkspace ? { display: "none" } : undefined}
        >
          {!activeGroup ? (
            <div className={styles.emptyBox}>
              选择或新建团队任务后，可在此实时查看方案正文、对比版本改动并完成确认。
            </div>
          ) : isWorking ? (
            <div className={styles.docCanvas}>
              <div className={styles.execStageCard}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    ⚡ AI 团队正在协同起草
                  </div>
                  <div
                    style={{ display: "flex", alignItems: "center", gap: 6 }}
                  >
                    {onPauseTask && (
                      <button
                        type="button"
                        disabled={pausingTask}
                        className={`${styles.btnAmber} ${styles.btnSm}`}
                        onClick={() => void onPauseTask()}
                      >
                        <Pause size={12} />
                        <span>{pausingTask ? "正在暂停…" : "暂停任务"}</span>
                      </button>
                    )}
                  </div>
                </div>
                {activeRoles.map((r, idx) => {
                  const activeIdx =
                    stage === "planning"
                      ? 0
                      : stage === "checking"
                      ? Math.max(0, activeRoles.length - 1)
                      : Math.min(1, Math.max(0, activeRoles.length - 1));
                  const st =
                    idx < activeIdx
                      ? "done"
                      : idx === activeIdx
                      ? "active"
                      : "pending";
                  return (
                    <div
                      key={r.agent_id}
                      className={`${styles.execStageRow} ${
                        st === "active" ? styles.execStageRowActive : ""
                      }`}
                    >
                      <span>
                        {idx + 1}. <strong>{r.name}</strong>
                      </span>
                      <span
                        className={`${styles.pipeStep} ${
                          st === "done"
                            ? styles.pipeDone
                            : st === "active"
                            ? styles.pipeActive
                            : ""
                        }`}
                      >
                        {st === "done" ? (
                          <>
                            <span className={styles.pipeCheck}>✓</span>
                            <span>已完成</span>
                          </>
                        ) : st === "active" ? (
                          stage === "checking" ? (
                            "核对中…"
                          ) : (
                            "写作中…"
                          )
                        ) : (
                          "等待中"
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>

              <DeliverableDraftPreview
                stage={stage}
                streamingDraft={streamingDraft}
                streamingDraftRoleName={streamingDraftRoleName}
                streamingDraftComplete={streamingDraftComplete}
                liveActivity={liveActivity}
                groupCitations={groupCitations}
                staleReqSet={staleReqSet}
                onOpenCiteDrawer={onOpenCiteDrawer}
                onOpenTaskFile={onOpenTaskFile}
              />
            </div>
          ) : !curVer ? (
            <div
              className={styles.emptyBox}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Sparkles size={18} />
              <div>
                {activeGroup.sop_summary
                  ? "暂无交付物，请在 SOP 运行态画布查看节点进度。"
                  : stage === "need_info"
                  ? "回答左侧问题后，AI 团队会立即生成第 1 版方案。"
                  : stage === "paused"
                  ? "任务已暂停。继续任务将按原要求重新生成；也可以在左侧补充说明后再生成。"
                  : "本次生成尚未完成，可在左侧点击「重试」或补充说明。"}
              </div>
              {stage === "paused" && onResumeTask && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <button
                    type="button"
                    disabled={resumingTask}
                    className={`${styles.btnPrimary} ${styles.btnSm}`}
                    onClick={() => void onResumeTask()}
                  >
                    <Play size={13} />
                    <span>{resumingTask ? "正在继续…" : "继续任务"}</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className={styles.docCanvas}>
              {/* Post-Approval Step-by-Step Execution Monitor */}
              {activeGroup.execution &&
                (stage === "exec_countdown" ||
                  stage === "executing_actions" ||
                  stage === "exec_stopped") && (
                  <div
                    className={styles.execStageCard}
                    style={
                      stage === "exec_stopped"
                        ? {
                            borderColor: "rgba(220, 38, 38, 0.35)",
                            background: "var(--accent-red-bg)",
                          }
                        : stage === "exec_countdown"
                        ? {
                            borderColor: "rgba(217, 119, 6, 0.35)",
                            background: "var(--accent-amber-bg)",
                          }
                        : undefined
                    }
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>
                        {stage === "exec_countdown"
                          ? "⏳ 即将执行的动作清单（8 秒内可撤销）"
                          : stage === "executing_actions"
                          ? "⚡ 正在保存验收结果（可随时紧急停止）"
                          : "⛔ 验收已停止"}
                      </strong>
                      <span
                        className={`${styles.riskTag} ${
                          stage === "exec_stopped"
                            ? styles.riskHigh
                            : stage === "exec_countdown"
                            ? styles.riskMid
                            : styles.riskLow
                        }`}
                      >
                        {stage === "exec_stopped"
                          ? "已拦截后续步骤"
                          : stage === "exec_countdown"
                          ? `剩 ${countdownLeft} 秒`
                          : "分步执行中"}
                      </span>
                    </div>

                    <div className={styles.execActionList}>
                      {activeGroup.execution.steps.map((s, idx) => {
                        const stBadge =
                          s.status === "done" ? (
                            s.reversible || stage !== "exec_stopped" ? (
                              <span
                                className={`${styles.pipeStep} ${styles.pipeDone}`}
                              >
                                <span className={styles.pipeCheck}>✓</span>
                                <span>
                                  {stage === "exec_stopped"
                                    ? "已完成 · 可撤回"
                                    : "已完成"}
                                </span>
                              </span>
                            ) : (
                              <span
                                className={`${styles.pipeStep} ${styles.pipeWarn}`}
                              >
                                已完成 · 需手动处理
                              </span>
                            )
                          ) : s.status === "running" ? (
                            <span
                              className={`${styles.pipeStep} ${styles.pipeActive}`}
                            >
                              执行中…
                            </span>
                          ) : s.status === "cancelled" ? (
                            <span
                              className={`${styles.pipeStep} ${styles.pipeRed}`}
                            >
                              已拦截，未执行
                            </span>
                          ) : s.status === "reverted" ? (
                            <span
                              className={`${styles.pipeStep} ${styles.pipeWarn}`}
                            >
                              已撤回
                            </span>
                          ) : (
                            <span className={styles.pipeStep}>等待执行</span>
                          );

                        return (
                          <div
                            key={s.id}
                            className={styles.execActionRow}
                            style={{ background: "var(--bg-surface)" }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div
                                style={{
                                  fontWeight: 600,
                                  color: "var(--text-primary)",
                                }}
                              >
                                {idx + 1}. {s.label}
                              </div>
                              <div
                                style={{
                                  fontSize: 11.5,
                                  color: "var(--text-muted)",
                                  marginTop: 2,
                                }}
                              >
                                {s.risk_note}
                              </div>
                            </div>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                flexShrink: 0,
                              }}
                            >
                              <span
                                className={`${styles.riskTag} ${
                                  s.risk === "high"
                                    ? styles.riskHigh
                                    : s.risk === "medium"
                                    ? styles.riskMid
                                    : styles.riskLow
                                }`}
                              >
                                {s.risk === "high"
                                  ? "高风险"
                                  : s.risk === "medium"
                                  ? "中风险"
                                  : "低风险"}
                              </span>
                              {stBadge}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Checker Self-Check Summary Card */}
              {(curVer.check_fixed ||
                curVer.check_attention ||
                curVer.checker_summary) && (
                <div className={styles.selfCheckCard}>
                  {curVer.check_fixed && (
                    <div>
                      <strong style={{ color: "var(--text-primary)" }}>
                        检查 AI 已处理：
                      </strong>
                      {curVer.check_fixed}
                    </div>
                  )}
                  {(curVer.check_attention || curVer.checker_summary) && (
                    <div>
                      <strong style={{ color: "var(--text-primary)" }}>
                        建议重点确认：
                      </strong>
                      {curVer.check_attention || curVer.checker_summary}
                    </div>
                  )}
                </div>
              )}

              <WorkspaceFilesStrip
                activeGroup={activeGroup}
                hasDeliverableVersion={Boolean(curVer)}
                onOpenTaskFile={onOpenTaskFile}
              />

              {/* Rendered Markdown Document or Visual Markdown Diff */}
              <div id="ai-team-deliverable-view">
                {effectiveDocMode === "diff" && prevVer ? (
                  <DeliverableMarkdownDiff
                    oldVersion={prevVer.version}
                    newVersion={curVer.version}
                    oldMd={prevVer.content_md}
                    newMd={curVer.content_md}
                    onlyChanges={onlyChanges}
                    onToggleOnlyChanges={onToggleOnlyChanges}
                    rejectionReason={prevVer.human_comment || undefined}
                    groupCitations={groupCitations}
                    staleReqSet={staleReqSet}
                    onOpenCiteDrawer={onOpenCiteDrawer}
                    onOpenFile={onOpenTaskFile}
                  />
                ) : (
                  <DeliverableMarkdown
                    contentMd={curVer.content_md}
                    groupCitations={groupCitations}
                    staleReqSet={staleReqSet}
                    onOpenCiteDrawer={onOpenCiteDrawer}
                    onOpenFile={onOpenTaskFile}
                  />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Panel Footer */}
        {showActions && activeGroup && curVer && !isWorking && (
          <div className={styles.acceptFooter}>
            <div className={styles.acceptBar}>
              {!isLatestVersion ? (
                <>
                  <span className={styles.acceptInfo}>
                    正在查看历史版本（第 {curVer.version} 版）
                  </span>
                  <button
                    type="button"
                    className={`${styles.btnPrimary} ${styles.btnSm}`}
                    onClick={() => onSelectVersion(versions[0].version)}
                  >
                    回到最新版
                  </button>
                </>
              ) : stage === "exec_countdown" ? (
                <>
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--accent-amber)",
                    }}
                  >
                    {countdownLeft > 0
                      ? `⏳ 还剩 ${countdownLeft} 秒可撤回`
                      : "⏳ 正在确认执行状态…"}
                  </span>
                  <div style={{ display: "flex", gap: 8 }}>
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
                      data-tour-target="cancel-exec-btn"
                      disabled={countdownLeft <= 0}
                      className={`${styles.btnDanger} ${styles.btnSm}`}
                      onClick={() => void onCancelExecCountdown()}
                    >
                      撤销审批
                    </button>
                  </div>
                </>
              ) : stage === "executing_actions" && activeGroup.execution ? (
                <>
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--accent-blue)",
                    }}
                  >
                    ⚡ 正在处理验收第{" "}
                    {Math.min(
                      (activeGroup.execution.current_step_idx ?? 0) + 1,
                      activeGroup.execution.steps.length,
                    )}{" "}
                    / {activeGroup.execution.steps.length} 步
                  </span>
                  <button
                    type="button"
                    className={styles.btnDanger}
                    onClick={() => void onEmergencyStopExec()}
                  >
                    紧急停止
                  </button>
                </>
              ) : stage === "exec_stopped" && activeGroup.execution ? (
                <>
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--accent-red)",
                    }}
                  >
                    {activeGroup.execution.steps.some(
                      (s) => s.status === "done" && !s.reversible,
                    )
                      ? "⛔ 已停止，含需手动处理项，请核对清单"
                      : "⛔ 已停止，剩余动作未执行"}
                  </span>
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
                </>
              ) : stage === "approved" ? (
                <>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: "var(--accent-green)",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <Check size={14} />
                    <span>
                      已由 {approverName} 确认完成（第 {curVer.version} 版）
                    </span>
                  </span>
                  <div style={{ display: "flex", gap: 8 }}>
                    {isTaskApprover && (
                      <button
                        type="button"
                        className={`${styles.btnSecondary} ${styles.btnSm}`}
                        onClick={onOpenManualEdit}
                      >
                        直接编辑
                      </button>
                    )}
                  </div>
                </>
              ) : stage === "paused" ? (
                <>
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--accent-amber)",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <Pause size={14} />
                    <span>本轮改稿已暂停，当前显示第 {curVer.version} 版</span>
                  </span>
                  <div style={{ display: "flex", gap: 8 }}>
                    {isTaskApprover && (
                      <button
                        type="button"
                        className={`${styles.btnSecondary} ${styles.btnSm}`}
                        onClick={onOpenManualEdit}
                      >
                        直接编辑
                      </button>
                    )}
                    {onResumeTask && (
                      <button
                        type="button"
                        data-tour-target="resume-task-btn"
                        disabled={resumingTask}
                        className={`${styles.btnPrimary} ${styles.btnSm}`}
                        onClick={() => void onResumeTask()}
                      >
                        <Play size={13} />
                        <span>{resumingTask ? "正在继续…" : "继续任务"}</span>
                      </button>
                    )}
                  </div>
                </>
              ) : isTaskApprover ? (
                (() => {
                  const blockedByConflict = Boolean(activeGroup.conflict);
                  const blockedByCollabs =
                    unconfirmedCollabs.length > 0 || pendingReqs.length > 0;
                  const waitNames =
                    unconfirmedCollabs.map((c) => c.user_name).join("、") ||
                    (pendingReqs[0]?.target_user_name ?? "");
                  const approveDisabled =
                    approving || blockedByConflict || blockedByCollabs;
                  const approveLabel = blockedByConflict
                    ? "先统一意见"
                    : blockedByCollabs
                    ? `等 ${waitNames} 确认后完成`
                    : "验收并保存交付物";

                  return (
                    <>
                      <button
                        type="button"
                        className={styles.iconChipBtn}
                        onClick={onOpenManualEdit}
                      >
                        <Pencil size={13} />
                        <span>直接编辑</span>
                      </button>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          data-tour-target="approve-or-confirm-btn"
                          disabled={approveDisabled}
                          className={styles.btnPrimary}
                          onClick={onRequestApprove}
                        >
                          <Check size={14} />
                          <span>{approving ? "提交中…" : approveLabel}</span>
                        </button>
                      </div>
                    </>
                  );
                })()
              ) : (
                (() => {
                  const signed = myCollab?.status === "confirmed";
                  const focusHint = myCollab
                    ? `重点看：${myCollab.focus}`
                    : `由 ${approverName} 最终确认 · 可在左侧提问或提修改意见`;
                  return (
                    <>
                      <span
                        style={{
                          fontSize: 12,
                          color: "var(--text-secondary)",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          maxWidth: 320,
                          minWidth: 0,
                        }}
                      >
                        <HumanAvatar
                          userId={currentUserId}
                          name={currentUserDisplayName}
                        />
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                          title={focusHint}
                        >
                          {focusHint}
                        </span>
                      </span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          type="button"
                          data-tour-target="approve-or-confirm-btn"
                          disabled={signed || signingOff}
                          className={
                            signed ? styles.btnSecondary : styles.btnPrimary
                          }
                          onClick={() => {
                            setSigningOff(true);
                            void onConfirmCollaborator().finally(() =>
                              setSigningOff(false),
                            );
                          }}
                        >
                          <Check size={14} />
                          <span>
                            {signed ? "你已确认没问题" : "我负责的部分没问题"}
                          </span>
                        </button>
                      </div>
                    </>
                  );
                })()
              )}
            </div>
          </div>
        )}
      </aside>
    </>
  );
}
