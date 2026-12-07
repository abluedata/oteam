import { useEffect, useState } from "react";
import { Space, Tooltip } from "antd";
import {
  Check,
  Copy,
  Download,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pencil,
  Play,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
  AiTeamHumanRequest,
  AiTeamPipelineRole,
  AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import { exportDeliverableMd } from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";
import {
  DeliverableMarkdown,
  DeliverableMarkdownDiff,
} from "./DeliverableMarkdown";
import { HumanAvatar } from "./TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";

export interface LiveToolActivityItem {
  id: string;
  stage: string;
  roleName?: string;
  title: string;
  status: "running" | "completed" | "failed";
  ts: number;
}

export interface LiveExecutionActivity {
  runner?: string;
  stage?: string;
  roleName?: string;
  thinking?: string;
  tools: LiveToolActivityItem[];
  totalToolEvents: number;
}

export interface DeliverableRightPanelProps {
  currentUserId: number;
  currentUserDisplayName: string;
  currentUserRoleTitle?: string;
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  versions: AiTeamDeliverableVersion[];
  curVer: AiTeamDeliverableVersion | null;
  prevVer: AiTeamDeliverableVersion | null;
  isLatestVersion: boolean;
  isTaskApprover: boolean;
  rightCollapsed: boolean;
  docMode: "doc" | "diff";
  onlyChanges: boolean;
  resizing: boolean;
  approving?: boolean;
  pausingTask?: boolean;
  resumingTask?: boolean;
  streamingDraft?: string;
  liveActivity?: LiveExecutionActivity | null;
  countdownLeft: number;
  groupCitations: AiTeamGroupCitation[];
  staleReqSet: Set<string>;
  humanRequests: AiTeamHumanRequest[];
  onToggleRightCollapsed: (next?: boolean) => void;
  onSelectVersion: (v: number | null) => void;
  onChangeDocMode: (mode: "doc" | "diff") => void;
  onToggleOnlyChanges: () => void;
  onSetResizing: (next: boolean) => void;
  onResetWidth: () => void;
  onOpenManualEdit: () => void;
  onOpenCiteDrawer: (msgPk: number) => void;
  onSubmitRevision: (comment: string) => Promise<void>;
  onConfirmCollaborator: () => Promise<void>;
  onRequestApprove: () => void;
  onPauseTask?: () => Promise<void>;
  onResumeTask?: () => Promise<void>;
  canEditRoles?: boolean;
  onOpenEditTaskRoles?: () => void;
  onStartExecNow: () => Promise<void>;
  onCancelExecCountdown: () => Promise<void>;
  onEmergencyStopExec: () => Promise<void>;
  onRollbackExec: () => Promise<void>;
  toast: ToastFn;
}

const REVISION_QUICK_SAMPLES = [
  "补充异常情况与失败退回验证条件",
  "补充接口防重与高并发限流说明",
  "细化用户前台提示文案与边界条件",
];

export function DeliverableRightPanel({
  currentUserId,
  currentUserDisplayName,
  currentUserRoleTitle,
  activeGroup,
  activeRoles,
  versions,
  curVer,
  prevVer,
  isLatestVersion,
  isTaskApprover,
  rightCollapsed,
  docMode,
  onlyChanges,
  resizing,
  approving = false,
  pausingTask = false,
  resumingTask = false,
  streamingDraft = "",
  liveActivity = null,
  countdownLeft,
  groupCitations,
  staleReqSet,
  humanRequests,
  onToggleRightCollapsed,
  onSelectVersion,
  onChangeDocMode,
  onToggleOnlyChanges,
  onSetResizing,
  onResetWidth,
  onOpenManualEdit,
  onOpenCiteDrawer,
  onSubmitRevision,
  onConfirmCollaborator,
  onRequestApprove,
  onPauseTask,
  onResumeTask,
  canEditRoles = false,
  onOpenEditTaskRoles,
  onStartExecNow,
  onCancelExecCountdown,
  onEmergencyStopExec,
  onRollbackExec,
  toast,
}: DeliverableRightPanelProps) {
  const [copied, setCopied] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [revisionDraft, setRevisionDraft] = useState("");
  const [submittingRev, setSubmittingRev] = useState(false);
  const [signingOff, setSigningOff] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
    setRevisionDraft("");
  }, [activeGroup?.group_id]);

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
    stage === "planning" || stage === "executing" || stage === "checking";
  const approverName =
    activeGroup?.approver_name || activeGroup?.owner_name || "负责人";
  const collabs = activeGroup?.collaborators ?? [];
  const unconfirmedCollabs = collabs.filter((c) => c.status !== "confirmed");
  const pendingReqs = humanRequests.filter(
    (r) => r.group_id === activeGroup?.group_id && r.status === "pending",
  );
  const myCollab = collabs.find((c) => c.user_id === currentUserId);
  const effectiveDocMode = docMode === "diff" && prevVer ? "diff" : "doc";

  const handleSendRevision = async () => {
    const clean = revisionDraft.trim();
    if (!clean || submittingRev) {
      toast("请写一句需要修改的地方", "warn");
      return;
    }
    setSubmittingRev(true);
    try {
      await onSubmitRevision(clean);
      setRevisionDraft("");
      setDrawerOpen(false);
    } finally {
      setSubmittingRev(false);
    }
  };

  return (
    <aside className={styles.rightCol}>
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

      {/* Right Panel Header */}
      <div className={`${styles.rightHeader} ${styles.detailHeader}`}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          {versions.length > 0 ? (
            <select
              className={styles.versionSelect}
              aria-label="选择成果版本"
              value={curVer ? String(curVer.version) : ""}
              onChange={(e) => onSelectVersion(Number(e.target.value))}
            >
              {versions.map((v, idx) => (
                <option key={v.version} value={String(v.version)}>
                  第 {v.version} 版{idx === 0 ? "（最新）" : ""}
                </option>
              ))}
            </select>
          ) : (
            <span style={{ fontSize: 13.5, fontWeight: 700 }}>成果审阅</span>
          )}

          {versions.length >= 2 && prevVer && !isWorking && (
            <div className={styles.segmentedWrap}>
              <button
                type="button"
                data-tour-target="diff-toggle"
                className={`${styles.segmentedBtn} ${
                  effectiveDocMode === "diff" ? styles.segmentedBtnActive : ""
                }`}
                onClick={() => onChangeDocMode("diff")}
              >
                对比改动
              </button>
              <button
                type="button"
                className={`${styles.segmentedBtn} ${
                  effectiveDocMode === "doc" ? styles.segmentedBtnActive : ""
                }`}
                onClick={() => onChangeDocMode("doc")}
              >
                查看全文
              </button>
            </div>
          )}
        </div>

        <Space size={6}>
          {curVer && !isWorking && (
            <>
              <Tooltip title="复制当前版本全文">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  onClick={() => void handleCopyDoc()}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
              </Tooltip>
              <Tooltip title="导出 Markdown 文件">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  onClick={() =>
                    exportDeliverableMd(
                      activeGroup?.name || curVer.title,
                      curVer.version,
                      curVer.content_md,
                    )
                  }
                >
                  <Download size={13} />
                  <span>导出 .md</span>
                </button>
              </Tooltip>
            </>
          )}
          <Tooltip title="收起成果栏（Alt+]）">
            <button
              type="button"
              className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
              aria-label="收起右栏"
              onClick={() => onToggleRightCollapsed(true)}
            >
              <PanelRightClose size={14} />
            </button>
          </Tooltip>
        </Space>
      </div>

      {/* Right Panel Body */}
      <div className={styles.rightBody}>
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
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {canEditRoles && onOpenEditTaskRoles && (
                    <button
                      type="button"
                      className={`${styles.btnSecondary} ${styles.btnSm}`}
                      onClick={onOpenEditTaskRoles}
                    >
                      <SlidersHorizontal size={12} />
                      <span>调整分工</span>
                    </button>
                  )}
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

            {liveActivity &&
              (liveActivity.runner ||
                liveActivity.thinking ||
                liveActivity.tools.length > 0) && (
                <div
                  className={styles.liveActivityCard}
                  role="status"
                  aria-label="实时执行动态"
                >
                  <div className={styles.liveActivityHeader}>
                    <span>
                      {liveActivity.roleName || "AI 引擎"}
                      {liveActivity.runner
                        ? ` · ${liveActivity.runner}`
                        : ""}
                    </span>
                    <span className={styles.liveActivityCount}>
                      {liveActivity.totalToolEvents > 0
                        ? `已调用 ${liveActivity.totalToolEvents} 步工具`
                        : "正在分析任务…"}
                    </span>
                  </div>
                  {liveActivity.thinking && (
                    <div className={styles.liveThinkingLine}>
                      {liveActivity.thinking}
                    </div>
                  )}
                  {liveActivity.tools.length > 0 && (
                    <div className={styles.liveToolList}>
                      {liveActivity.tools.slice(-6).map((item) => (
                        <div key={item.id} className={styles.liveToolRow}>
                          <span
                            className={
                              item.status === "completed"
                                ? styles.liveToolDotDone
                                : item.status === "failed"
                                ? styles.liveToolDotFailed
                                : styles.liveToolDotRunning
                            }
                          />
                          <span className={styles.liveToolTitle}>
                            {item.title}
                          </span>
                          <span
                            className={`${styles.liveToolStatus} ${
                              item.status === "failed"
                                ? styles.liveToolStatusFailed
                                : ""
                            }`}
                          >
                            {item.status === "completed"
                              ? "完成"
                              : item.status === "failed"
                              ? "失败"
                              : "进行中"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

            <div className={styles.streamingDraftCard}>
              {streamingDraft ? (
                <DeliverableMarkdown
                  contentMd={streamingDraft}
                  groupCitations={groupCitations}
                  staleReqSet={staleReqSet}
                  onOpenCiteDrawer={onOpenCiteDrawer}
                />
              ) : (
                <span style={{ color: "var(--text-muted)" }}>
                  {liveActivity &&
                  (liveActivity.tools.length > 0 || liveActivity.thinking)
                    ? stage === "planning"
                      ? "正在结合目录代码生成规划大纲…"
                      : stage === "checking"
                      ? "正在核对交付内容与代码细节…"
                      : "正在结合项目代码起草交付正文…"
                    : "正在整理要求并生成内容…"}
                </span>
              )}
              <span className={styles.caret} />
            </div>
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
              {stage === "need_info"
                ? "回答左侧问题后，AI 团队会立即生成第 1 版方案。"
                : stage === "paused"
                ? "任务已暂停。继续任务将按原要求重新生成；也可以在左侧补充说明后再生成。"
                : "本次生成尚未完成，可在左侧点击「重试」或补充说明。"}
            </div>
            {stage === "paused" && (
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {canEditRoles && onOpenEditTaskRoles && (
                  <button
                    type="button"
                    className={`${styles.btnSecondary} ${styles.btnSm}`}
                    onClick={onOpenEditTaskRoles}
                  >
                    <SlidersHorizontal size={12} />
                    <span>调整分工</span>
                  </button>
                )}
                {onResumeTask && (
                  <button
                    type="button"
                    disabled={resumingTask}
                    className={`${styles.btnPrimary} ${styles.btnSm}`}
                    onClick={() => void onResumeTask()}
                  >
                    <Play size={13} />
                    <span>{resumingTask ? "正在继续…" : "继续任务"}</span>
                  </button>
                )}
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
                        ? "⚡ AI 正在分步执行（可随时紧急停止）"
                        : "⛔ AI 执行已紧急停止"}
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

            {/* Rendered Markdown Document or Visual Markdown Diff */}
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
              />
            ) : (
              <DeliverableMarkdown
                contentMd={curVer.content_md}
                groupCitations={groupCitations}
                staleReqSet={staleReqSet}
                onOpenCiteDrawer={onOpenCiteDrawer}
              />
            )}
          </div>
        )}
      </div>

      {/* Right Panel Footer + Inline Revision Drawer */}
      {activeGroup && curVer && !isWorking && (
        <div className={styles.acceptFooter}>
          {drawerOpen && (
            <div className={styles.revisionDrawer}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>
                {isTaskApprover
                  ? `对第 ${curVer.version} 版提出修改要求`
                  : `以 ${currentUserDisplayName}${
                      currentUserRoleTitle ? `（${currentUserRoleTitle}）` : ""
                    } 身份提修改意见`}
              </div>
              <textarea
                className={styles.composerTextarea}
                style={{ minHeight: 74, background: "var(--bg-surface)" }}
                placeholder="写下哪里需要补充、调整做法或统一意见……"
                value={revisionDraft}
                onChange={(e) => setRevisionDraft(e.target.value)}
              />
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {REVISION_QUICK_SAMPLES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={styles.miniBtn}
                      onClick={() => setRevisionDraft(s)}
                    >
                      + {s}
                    </button>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className={`${styles.btnSecondary} ${styles.btnSm}`}
                    onClick={() => setDrawerOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={submittingRev}
                    className={`${styles.btnPrimary} ${styles.btnSm}`}
                    onClick={() => void handleSendRevision()}
                  >
                    {submittingRev ? "提交中…" : "提交给 AI 修改"}
                  </button>
                </div>
              </div>
            </div>
          )}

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
                  ⚡ AI 正在执行第{" "}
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
                  <button
                    type="button"
                    data-tour-target="revise-btn"
                    className={`${styles.btnSecondary} ${styles.btnSm}`}
                    onClick={() => setDrawerOpen((v) => !v)}
                  >
                    {isTaskApprover ? "退回重改" : "提修改意见"}
                  </button>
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
                  <button
                    type="button"
                    data-tour-target="revise-btn"
                    className={`${styles.btnSecondary} ${styles.btnSm}`}
                    onClick={() => setDrawerOpen((v) => !v)}
                  >
                    提修改意见
                  </button>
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
                  : "确认并交给 AI 执行";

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
                        data-tour-target="revise-btn"
                        className={styles.btnSecondary}
                        onClick={() => setDrawerOpen((v) => !v)}
                      >
                        提修改意见
                      </button>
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
                  : `由 ${approverName} 最终确认 · 你也可以提修改意见`;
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
                        data-tour-target="revise-btn"
                        className={styles.btnSecondary}
                        onClick={() => setDrawerOpen((v) => !v)}
                      >
                        提修改意见
                      </button>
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
  );
}
