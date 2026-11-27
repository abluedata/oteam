import { useMemo, useState } from "react";
import { Button, Popconfirm, Space, Tag, Tooltip } from "antd";
import {
  Check,
  Copy,
  Download,
  Lock,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import { motion } from "motion/react";
import {
  aiTeamApi,
  type AiTeamDeliverableVersion,
  type AiTeamExperience,
  type AiTeamGroupCitation,
  type AiTeamPipelineRole,
  type AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import {
  computeLineDiff,
  exportDeliverableMd,
  humanVersionStatusLabel,
  taskStatusMeta,
} from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";
import { DeliverableMarkdown } from "./DeliverableMarkdown";
import type { LiveExecState } from "./TaskDetailMiddle";
import styles from "../AiTeamWorkspace.module.less";

function haltReasonLabel(code?: string): string {
  switch (code) {
    case "restart":
      return "服务重启中断";
    case "llm_error":
      return "模型调用异常";
    case "budget":
      return "已达预算上限";
    case "revision_limit":
      return "已达修订轮次上限";
    case "manual":
      return "已转人工接管";
    default:
      return "已触发熔断";
  }
}

export interface DeliverableRightPanelProps {
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  versions: AiTeamDeliverableVersion[];
  curVer: AiTeamDeliverableVersion | null;
  prevVer: AiTeamDeliverableVersion | null;
  isLatestVersion: boolean;
  isTaskOwner: boolean;
  rightCollapsed: boolean;
  rightTab: "doc" | "audit" | "basis";
  diffVisible: boolean;
  resizing: boolean;
  showExecStageBoard: boolean;
  liveExec: LiveExecState;
  sendingMsg: boolean;
  resuming?: boolean;
  approving?: boolean;
  streamingDraft?: string;
  onDisableExperience?: (exp: AiTeamExperience) => Promise<void>;
  groupCitations: AiTeamGroupCitation[];
  staleReqSet: Set<string>;
  taskExperiences: AiTeamExperience[];
  taskCandidateExps: AiTeamExperience[];
  basisCount: number;
  onToggleRightCollapsed: (next?: boolean) => void;
  onSetRightTab: (tab: "doc" | "audit" | "basis") => void;
  onSelectVersion: (v: number | null) => void;
  onToggleDiff: () => void;
  onSetResizing: (next: boolean) => void;
  onResetWidth: () => void;
  onSkipLiveExec: () => void;
  onAdvanceExecuting: () => void;
  onResumeHalted: () => void;
  onOpenManualEdit: () => void;
  onOpenCiteDrawer: (msgPk: number) => void;
  onOpenCitePicker: () => void;
  onOpenRejectModal: () => void;
  onApprove: () => void;
  onEditExperience: (exp: AiTeamExperience) => void;
  onReloadGroup: (gid: string) => Promise<unknown>;
  toast: ToastFn;
}

export function DeliverableRightPanel({
  activeGroup,
  activeRoles,
  versions,
  curVer,
  prevVer,
  isLatestVersion,
  isTaskOwner,
  rightCollapsed,
  rightTab,
  diffVisible,
  resizing,
  showExecStageBoard,
  liveExec,
  sendingMsg,
  resuming = false,
  approving = false,
  streamingDraft = "",
  onDisableExperience,
  groupCitations,
  staleReqSet,
  taskExperiences,
  taskCandidateExps,
  basisCount,
  onToggleRightCollapsed,
  onSetRightTab,
  onSelectVersion,
  onToggleDiff,
  onSetResizing,
  onResetWidth,
  onSkipLiveExec,
  onAdvanceExecuting,
  onResumeHalted,
  onOpenManualEdit,
  onOpenCiteDrawer,
  onOpenCitePicker,
  onOpenRejectModal,
  onApprove,
  onEditExperience,
  onReloadGroup,
  toast,
}: DeliverableRightPanelProps) {
  const [copied, setCopied] = useState(false);
  const [disablingExpId, setDisablingExpId] = useState<string | null>(null);
  const diffLines = useMemo(
    () =>
      diffVisible && prevVer && curVer
        ? computeLineDiff(prevVer.content_md, curVer.content_md)
        : [],
    [diffVisible, prevVer, curVer],
  );

  const handleCopyDoc = async () => {
    if (!curVer) return;
    try {
      await navigator.clipboard?.writeText(curVer.content_md || "");
      setCopied(true);
      toast("已复制交付物 Markdown 全文", "success");
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast("复制失败，请使用导出 .md", "warn");
    }
  };

  const activeStageMeta = taskStatusMeta(activeGroup?.pipeline_stage);
  const budgetBlocked = Boolean(
    activeGroup &&
      (activeGroup.budget_used_cents || 0) >=
        (activeGroup.budget_limit_cents || 2500),
  );
  const revisionBlocked = Boolean(
    activeGroup &&
      activeGroup.halt_reason === "revision_limit" &&
      (activeGroup.revision_count || 0) >= (activeGroup.max_revisions || 2),
  );
  const resumeDisabledReason = budgetBlocked
    ? "预算已触顶，请先在任务设置中调高预算上限"
    : revisionBlocked
    ? "已达修订轮次上限，请先在任务设置中调高轮次或手动编辑提交"
    : "";

  if (rightCollapsed) {
    return (
      <div
        className={styles.rightCollapsedRail}
        title="展开交付物审阅（Alt+]）"
        onClick={() => onToggleRightCollapsed(false)}
      >
        <PanelRightOpen size={16} />
        <span className={styles.railDot} />
        <span className={styles.railVer}>
          {curVer ? `v${curVer.version}` : "空"}
        </span>
        <span className={styles.railLabel}>展开交付物审阅</span>
      </div>
    );
  }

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
      <div className={styles.rightHeader}>
        <select
          className={styles.versionSelect}
          aria-label="选择交付物版本"
          value={curVer ? String(curVer.version) : ""}
          disabled={!versions.length}
          onChange={(e) => {
            onSelectVersion(Number(e.target.value));
          }}
        >
          {!activeGroup ? (
            <option value="">无版本</option>
          ) : !versions.length ? (
            <option value="">暂无版本</option>
          ) : (
            versions.map((v) => (
              <option key={v.version} value={String(v.version)}>
                v{v.version} · {humanVersionStatusLabel(v.human_status)}
              </option>
            ))
          )}
        </select>
        <Space size={6}>
          {curVer && (
            <>
              <Tooltip title="复制交付物 Markdown 全文">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  style={
                    copied
                      ? {
                          color: "var(--accent-green)",
                          borderColor: "var(--accent-green)",
                        }
                      : undefined
                  }
                  onClick={() => void handleCopyDoc()}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
              </Tooltip>
              <Tooltip title="导出当前版本 Markdown">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  onClick={() =>
                    exportDeliverableMd(
                      curVer.title,
                      curVer.version,
                      curVer.content_md,
                    )
                  }
                >
                  <Download size={14} />
                  <span>导出 .md</span>
                </button>
              </Tooltip>
            </>
          )}
          <Tooltip title="收起交付物栏（Alt+]）">
            <button
              type="button"
              className={styles.iconChipBtn}
              aria-label="收起右栏"
              onClick={() => onToggleRightCollapsed(true)}
            >
              <PanelRightClose size={15} />
            </button>
          </Tooltip>
        </Space>
      </div>

      {activeGroup && (
        <div className={styles.rightTabs}>
          <button
            type="button"
            className={`${styles.rightTab} ${
              rightTab === "doc" ? styles.rightTabActive : ""
            }`}
            onClick={() => onSetRightTab("doc")}
          >
            交付物正文
            {rightTab === "doc" && (
              <motion.span
                layoutId="right-tab-underline"
                className={styles.rightTabIndicator}
                transition={{ type: "spring", stiffness: 520, damping: 38 }}
              />
            )}
          </button>
          <button
            type="button"
            data-tour-target="rtab-audit"
            className={`${styles.rightTab} ${
              rightTab === "audit" ? styles.rightTabActive : ""
            }`}
            onClick={() => onSetRightTab("audit")}
          >
            经验与审计
            {taskCandidateExps.length > 0 && (
              <span className={`${styles.cntPill} ${styles.cntPillAmber}`}>
                {taskCandidateExps.length}
              </span>
            )}
            {rightTab === "audit" && (
              <motion.span
                layoutId="right-tab-underline"
                className={styles.rightTabIndicator}
                transition={{ type: "spring", stiffness: 520, damping: 38 }}
              />
            )}
          </button>
          <button
            type="button"
            className={`${styles.rightTab} ${
              rightTab === "basis" ? styles.rightTabActive : ""
            }`}
            onClick={() => onSetRightTab("basis")}
          >
            关联依据
            <span className={styles.cntPill}>{basisCount}</span>
            {rightTab === "basis" && (
              <motion.span
                layoutId="right-tab-underline"
                className={styles.rightTabIndicator}
                transition={{ type: "spring", stiffness: 520, damping: 38 }}
              />
            )}
          </button>
        </div>
      )}

      <div className={styles.rightBody}>
        {!activeGroup ? (
          <div className={styles.emptyBox}>
            选择或新建交付任务后，可在此审阅版本正文、对比行级变更并由负责人完成最终验收。
          </div>
        ) : rightTab === "doc" ? (
          <div className={styles.docCanvas}>
            {showExecStageBoard && (
              <div className={styles.execStageCard}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: 13,
                    fontWeight: 700,
                  }}
                >
                  <span>⚡ 实时协同执行进度</span>
                  {liveExec.active ? (
                    <Button size="small" type="link" onClick={onSkipLiveExec}>
                      跳过进度动画 ›
                    </Button>
                  ) : activeGroup.pipeline_stage === "executing" ? (
                    <Button
                      size="small"
                      type="primary"
                      loading={sendingMsg}
                      onClick={onAdvanceExecuting}
                    >
                      ▶ 完成执行并提交检查
                    </Button>
                  ) : (
                    <Tag color="processing">后台流水线实时运行中...</Tag>
                  )}
                </div>
                {activeRoles.map((r, idx) => {
                  const backendActiveIdx =
                    activeGroup.pipeline_stage === "planning"
                      ? 0
                      : activeGroup.pipeline_stage === "checking"
                      ? Math.max(0, activeRoles.length - 1)
                      : Math.min(1, Math.max(0, activeRoles.length - 1));
                  const status = liveExec.active
                    ? idx < liveExec.stageIndex
                      ? "done"
                      : idx === liveExec.stageIndex
                      ? "active"
                      : "pending"
                    : idx < backendActiveIdx
                    ? "done"
                    : idx === backendActiveIdx
                    ? "active"
                    : "pending";
                  return (
                    <div key={r.agent_id} className={styles.execStageRow}>
                      <span>
                        阶段 {idx + 1} · <strong>{r.name}</strong>
                      </span>
                      <Tag
                        color={
                          status === "done"
                            ? "green"
                            : status === "active"
                            ? "blue"
                            : "default"
                        }
                      >
                        {status === "done"
                          ? "已完成 ✓"
                          : status === "active"
                          ? "执行中..."
                          : "等待中"}
                      </Tag>
                    </div>
                  );
                })}
              </div>
            )}

            {showExecStageBoard && streamingDraft && (
              <div className={styles.streamingDraftCard}>
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: "var(--accent-blue)",
                    marginBottom: 6,
                  }}
                >
                  ✦ 实时生成预览
                </div>
                {streamingDraft}
              </div>
            )}

            {!curVer ? (
              <div className={styles.emptyBox}>
                当前任务尚无交付物版本（处于「{activeStageMeta.label}」状态）。
                <br />
                请在中栏补充任务目标或上传参考资料，角色流水线将自动产出 v1 交付物。
              </div>
            ) : (
              <>
                <div className={styles.docHeaderRow}>
                  <div>
                    <div className={styles.docTitle}>{curVer.title}</div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-muted)",
                        marginTop: 4,
                      }}
                    >
                      {curVer.page_summary} · 校验码{" "}
                      <code>{curVer.content_hash.slice(0, 10)}</code>
                    </div>
                  </div>
                  {prevVer && (
                    <button
                      type="button"
                      className={styles.miniBtn}
                      onClick={onToggleDiff}
                    >
                      {diffVisible
                        ? "返回正文视图"
                        : `对比 v${prevVer.version} 变更`}
                    </button>
                  )}
                </div>

                <div className={styles.provLine}>
                  <button
                    type="button"
                    className={styles.provLink}
                    onClick={() => onSetRightTab("basis")}
                  >
                    溯源引用 {groupCitations.length} 处
                  </button>
                  {(curVer.experiences ?? []).map((e) => (
                    <button
                      key={e.exp_id}
                      type="button"
                      className={styles.provLink}
                      onClick={() => onSetRightTab("basis")}
                    >
                      应用经验 #{e.exp_id} v{e.version}
                    </button>
                  ))}
                </div>

                {diffVisible && prevVer ? (
                  <div className={styles.diffBox}>
                    {diffLines.map((line, i) => (
                      <div
                        key={i}
                        className={
                          line.kind === "add"
                            ? styles.diffAdd
                            : line.kind === "del"
                            ? styles.diffDel
                            : styles.diffSame
                        }
                      >
                        {line.kind === "add"
                          ? "+ "
                          : line.kind === "del"
                          ? "- "
                          : "  "}
                        {line.text}
                      </div>
                    ))}
                  </div>
                ) : (
                  <DeliverableMarkdown
                    contentMd={curVer.content_md}
                    groupCitations={groupCitations}
                    staleReqSet={staleReqSet}
                    onOpenCiteDrawer={onOpenCiteDrawer}
                  />
                )}

                {taskCandidateExps.length > 0 && (
                  <div
                    className={`${styles.typingRow} ${styles.typingRowClickable}`}
                    onClick={() => onSetRightTab("audit")}
                  >
                    <span>
                      ✨ 发现 {taskCandidateExps.length} 条待审核团队经验候选
                    </span>
                    <strong style={{ color: "var(--accent-blue)" }}>
                      前往「经验与审计」›
                    </strong>
                  </div>
                )}
              </>
            )}
          </div>
        ) : rightTab === "audit" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 8 }}>
                本任务提炼的团队经验（8 字段独立审核）
              </div>
              {taskExperiences.length === 0 ? (
                <div className={styles.emptyBox}>
                  本任务尚未提炼经验候选（退回修订时自动提取）。
                </div>
              ) : (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 10 }}
                >
                  {taskExperiences.map((exp) => (
                    <div key={exp.exp_id} className={styles.expCard}>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <strong>
                          #{exp.exp_id} v{exp.version} · {exp.title}
                        </strong>
                        <Tag
                          color={
                            exp.status === "published"
                              ? "green"
                              : exp.status === "disabled"
                              ? "default"
                              : "orange"
                          }
                        >
                          {exp.status === "published"
                            ? "已发布生效"
                            : exp.status === "disabled"
                            ? "已停用"
                            : "待审核"}
                        </Tag>
                      </div>
                      <div style={{ fontSize: 12.5 }}>
                        <strong>适用：</strong>
                        {exp.applicable_when}
                      </div>
                      <div style={{ fontSize: 12.5 }}>
                        <strong>不适用：</strong>
                        {exp.not_applicable_when}
                      </div>
                      <div style={{ fontSize: 12.5 }}>
                        <strong>步骤：</strong>
                        {exp.action_steps}
                      </div>
                      <Space size={8}>
                        <Button
                          size="small"
                          type="primary"
                          data-tour-target="publish-exp-btn"
                          onClick={() => onEditExperience(exp)}
                        >
                          {exp.status === "published"
                            ? "编辑并升级"
                            : "审核并发布"}
                        </Button>
                        {exp.status === "published" && (
                          <Popconfirm
                            title="确认停用这条团队经验？"
                            description="停用后不再自动应用到后续新任务。"
                            okText="确认停用"
                            cancelText="取消"
                            okButtonProps={{ danger: true }}
                            onConfirm={() => {
                              setDisablingExpId(exp.exp_id);
                              const run = onDisableExperience
                                ? onDisableExperience(exp)
                                : aiTeamApi
                                    .disableExperience(exp.exp_id)
                                    .then(() => {
                                      toast(`已停用经验 #${exp.exp_id}`, "info");
                                      return onReloadGroup(activeGroup.group_id);
                                    });
                              void Promise.resolve(run).finally(() =>
                                setDisablingExpId(null),
                              );
                            }}
                          >
                            <Button
                              size="small"
                              danger
                              loading={disablingExpId === exp.exp_id}
                            >
                              停用
                            </Button>
                          </Popconfirm>
                        )}
                      </Space>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontSize: 13.5, fontWeight: 700, marginBottom: 8 }}>
                交付版本与验收审计记录
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {versions.map((v) => (
                  <div
                    key={v.version}
                    style={{
                      padding: "10px 12px",
                      borderRadius: 10,
                      border: "1px solid var(--border-default)",
                      cursor: "pointer",
                    }}
                    onClick={() => {
                      onSelectVersion(v.version);
                      onSetRightTab("doc");
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      <span>
                        v{v.version} · {humanVersionStatusLabel(v.human_status)}
                      </span>
                      <span style={{ fontSize: 12, opacity: 0.65 }}>
                        {v.time_label || ""}
                      </span>
                    </div>
                    {v.checker_summary && (
                      <div style={{ fontSize: 12, opacity: 0.78, marginTop: 4 }}>
                        自检：{v.checker_summary}
                      </div>
                    )}
                    {v.human_comment && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--accent-amber)",
                          marginTop: 3,
                        }}
                      >
                        退回意见：{v.human_comment}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <strong style={{ fontSize: 13.5 }}>
                关联团队公开对话（{groupCitations.length}）
              </strong>
              <Button size="small" type="primary" onClick={onOpenCitePicker}>
                + 引入团队公开对话
              </Button>
            </div>
            {groupCitations.length === 0 ? (
              <div className={styles.emptyBox}>
                当前任务未关联外部公开对话。
              </div>
            ) : (
              groupCitations.map((c) => {
                const isStale = Boolean(
                  (c.requirement_id && staleReqSet.has(c.requirement_id)) ||
                    c.requirement_status === "revoked",
                );
                return (
                  <div
                    key={c.msg_pk}
                    className={`${styles.citeCard} ${
                      isStale ? styles.citeCardStale : ""
                    }`}
                    onClick={() => onOpenCiteDrawer(c.msg_pk)}
                  >
                    <div className={styles.citeHead}>
                      <strong>
                        {c.owner_name} · {c.citation_code}
                      </strong>
                      <span>展开溯源 ↗</span>
                    </div>
                    <div className={styles.citeQuote}>{c.quote_excerpt}</div>
                  </div>
                );
              })
            )}

            <strong style={{ fontSize: 13.5 }}>
              本版本应用的团队经验快照（{curVer?.experiences?.length ?? 0}）
            </strong>
            {(curVer?.experiences ?? []).length === 0 ? (
              <div className={styles.emptyBox}>
                本版本暂无自动应用的生效团队经验。
              </div>
            ) : (
              curVer!.experiences.map((e) => (
                <div
                  key={e.exp_id}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 10,
                    border: "1px solid var(--border-default)",
                    fontSize: 13,
                  }}
                >
                  <strong>
                    #{e.exp_id} v{e.version}
                  </strong>{" "}
                  · {e.title}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div className={styles.acceptBar}>
        {!activeGroup ? (
          <div className={styles.acceptInfo}>
            创建任务后可由负责人执行最终验收
          </div>
        ) : activeGroup.pipeline_stage === "halted" ? (
          !isTaskOwner ? (
            <div className={styles.acceptInfo}>
              <Lock
                size={13}
                style={{ verticalAlign: "-2px", marginRight: 4 }}
              />
              {haltReasonLabel(activeGroup.halt_reason)} · 仅任务负责人{" "}
              <strong>{activeGroup.owner_name}</strong> 可恢复执行或验收
            </div>
          ) : (
            <>
              <div
                className={styles.acceptInfo}
                style={{ color: "var(--accent-red)" }}
              >
                {haltReasonLabel(activeGroup.halt_reason)} · 交由负责人接管
              </div>
              <Space size={8} wrap>
                <Tooltip title={resumeDisabledReason || "解除熔断并重新执行 AI 流水线"}>
                  <button
                    type="button"
                    className={styles.btnSecondary}
                    disabled={Boolean(resumeDisabledReason) || resuming}
                    onClick={onResumeHalted}
                  >
                    {resuming ? "恢复中..." : "重新执行流水线"}
                  </button>
                </Tooltip>
                <button
                  type="button"
                  className={styles.btnSecondary}
                  onClick={onOpenManualEdit}
                >
                  手动编辑提交新版
                </button>
                {curVer && isLatestVersion && (
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    disabled={approving}
                    onClick={onApprove}
                  >
                    {approving
                      ? "验收中..."
                      : `人工接管 · 验收 v${curVer.version}`}
                  </button>
                )}
              </Space>
            </>
          )
        ) : !curVer ? (
          <>
            <div className={styles.acceptInfo}>
              等待产出首版交付物后开放验收
            </div>
            <button type="button" className={styles.btnPrimary} disabled>
              等待生成交付物
            </button>
          </>
        ) : !isLatestVersion && latestVerUrlHint(versions) ? (
          <>
            <div className={styles.acceptInfo}>
              当前查看历史版本 v{curVer.version}（仅最新版可验收）
            </div>
            <button
              type="button"
              className={styles.btnPrimary}
              onClick={() => {
                onSelectVersion(versions[0].version);
              }}
            >
              切回最新版 v{versions[0].version}
            </button>
          </>
        ) : !isTaskOwner ? (
          <div className={styles.acceptInfo}>
            <Lock
              size={13}
              style={{ verticalAlign: "-2px", marginRight: 4 }}
            />
            仅任务负责人 <strong>{activeGroup.owner_name}</strong> 可执行验收或退回
          </div>
        ) : activeGroup.pipeline_stage === "approved" ? (
          <>
            <div className={styles.acceptInfo}>
              {staleReqSet.size > 0
                ? "⚠️ 关联依据有新变更，可按需退回重修"
                : `✓ v${curVer.version} 已验收锁定`}
            </div>
            <Space size={8}>
              <button
                type="button"
                className={styles.btnSecondary}
                onClick={onOpenRejectModal}
              >
                退回重修
              </button>
              <button type="button" className={styles.btnPrimary} disabled>
                已完成 v{curVer.version} ✓
              </button>
            </Space>
          </>
        ) : (
          <>
            <div className={styles.acceptInfo}>
              {staleReqSet.size > 0
                ? "⚠️ 关联项目要求已变更，请核对后验收"
                : `负责人验收 · 修订 ${activeGroup.revision_count}/${activeGroup.max_revisions}`}
            </div>
            <Space size={8}>
              <button
                type="button"
                data-tour-target="reject-btn"
                className={styles.btnSecondary}
                onClick={onOpenRejectModal}
              >
                退回修改 ({activeGroup.revision_count}/
                {activeGroup.max_revisions})
              </button>
              <button
                type="button"
                data-tour-target="approve-btn"
                className={styles.btnPrimary}
                disabled={approving}
                onClick={onApprove}
              >
                {approving
                  ? "验收中..."
                  : `批准验收 v${curVer.version} ✓`}
              </button>
            </Space>
          </>
        )}
      </div>
    </aside>
  );
}

function latestVerUrlHint(versions: AiTeamDeliverableVersion[]): boolean {
  return Boolean(versions[0]);
}
