import { Button, Select, Skeleton, Tag, Tooltip } from "antd";
import {
  ArrowLeft,
  FileText,
  FolderOpen,
  History,
  MessageSquareQuote,
  PanelRightOpen,
  Radio,
  Settings2,
} from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamExperience,
  AiTeamGroupCitation,
  AiTeamGroupMessage,
  AiTeamPipelineRole,
  AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import { fmtYuan, taskStatusMeta } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

export interface LiveExecState {
  active: boolean;
  stageIndex: number;
  revealedCount: number;
}

export interface TaskDetailMiddleProps {
  loading: boolean;
  tasks: AiTeamTaskSummary[];
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  curVer: AiTeamDeliverableVersion | null;
  usedCents: number;
  limitCents: number;
  basisCount: number;
  canChannels: boolean;
  rightCollapsed: boolean;
  liveExec: LiveExecState;
  visibleMessages: AiTeamGroupMessage[];
  citeAttachMsgIdx: number;
  groupCitations: AiTeamGroupCitation[];
  staleReqSet: Set<string>;
  taskCandidateExps: AiTeamExperience[];
  composerText: string;
  pendingAttach: { name: string; content: string } | null;
  sendingMsg: boolean;
  currentUserDisplayName: string;
  onBackToBoard: () => void;
  onSelectTask: (gid: string) => void;
  onJumpToRightTab: (tab: "doc" | "audit" | "basis") => void;
  onExpandRightPanel: () => void;
  onOpenTaskDrawer: (drawer: "files" | "memory" | "channels") => void;
  onOpenTaskSettings: () => void;
  onOpenCiteDrawer: (msgPk: number) => void;
  onSkipLiveExec: () => void;
  onOpenCitePicker: () => void;
  onOpenRefDialog: () => void;
  onUpdateComposerText: (next: string) => void;
  onSetPendingAttach: (
    next: { name: string; content: string } | null,
  ) => void;
  onSendMessage: (overrideText?: string) => void;
  onOpenNewTask?: () => void;
}

export function TaskDetailMiddle({
  loading,
  tasks,
  activeGroup,
  activeRoles,
  curVer,
  usedCents,
  limitCents,
  basisCount,
  canChannels,
  rightCollapsed,
  liveExec,
  visibleMessages,
  citeAttachMsgIdx,
  groupCitations,
  staleReqSet,
  taskCandidateExps,
  composerText,
  pendingAttach,
  sendingMsg,
  currentUserDisplayName,
  onBackToBoard,
  onSelectTask,
  onJumpToRightTab,
  onExpandRightPanel,
  onOpenTaskDrawer,
  onOpenTaskSettings,
  onOpenCiteDrawer,
  onSkipLiveExec,
  onOpenCitePicker,
  onOpenRefDialog,
  onUpdateComposerText,
  onSetPendingAttach,
  onSendMessage,
  onOpenNewTask,
}: TaskDetailMiddleProps) {
  const activeStageMeta = taskStatusMeta(activeGroup?.pipeline_stage);
  const activePillCls =
    activeStageMeta.tone === "amber"
      ? styles.pillAmber
      : activeStageMeta.tone === "green"
      ? styles.pillGreen
      : activeStageMeta.tone === "red"
      ? styles.pillRed
      : styles.pillBlue;

  const renderMessageText = (text: string) => {
    const names = activeRoles
      .map((r) => r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .filter(Boolean);
    if (!names.length) return text;
    const regex = new RegExp(`(@(?:${names.join("|")}))`, "g");
    return text.split(regex).map((chunk, i) =>
      chunk.startsWith("@") ? (
        <span key={i} className={styles.mentionTag}>
          {chunk}
        </span>
      ) : (
        <span key={i}>{chunk}</span>
      ),
    );
  };

  return (
    <section className={`${styles.midCol} ${styles.viewEnter}`}>
      <div className={styles.colHeader}>
        <div className={styles.colTitleGroup}>
          <div className={styles.colTitleRow}>
            <button
              type="button"
              className={styles.iconChipBtn}
              onClick={onBackToBoard}
              title="返回组织看板总览"
            >
              <ArrowLeft size={13} />
              <span>看板</span>
            </button>
            <span className={styles.colTitle}>
              {activeGroup?.name || (loading ? "加载中..." : "尚未选择交付任务")}
            </span>
            {activeGroup && (
              <span className={`${styles.statusPill} ${activePillCls}`}>
                {activeStageMeta.label}
              </span>
            )}
            {tasks.length > 1 && activeGroup && (
              <Select
                size="small"
                value={activeGroup.group_id}
                style={{ minWidth: 168 }}
                onChange={(gid) => onSelectTask(gid)}
                options={tasks.map((t) => ({
                  value: t.group_id,
                  label: `${t.name} · ${taskStatusMeta(t.pipeline_stage).label}`,
                }))}
              />
            )}
          </div>
          {activeGroup && (
            <div className={styles.colSub}>
              负责人：{activeGroup.owner_name} ·{" "}
              {activeRoles.map((r) => r.name).join(" → ")} · 预算{" "}
              {fmtYuan(usedCents)}/{fmtYuan(limitCents)} ·{" "}
              <button
                type="button"
                style={{
                  border: "none",
                  background: "none",
                  padding: 0,
                  color: "var(--accent-blue)",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
                onClick={() => onJumpToRightTab("basis")}
              >
                可溯源依据 {basisCount} 项 ›
              </button>
            </div>
          )}
        </div>

        <div className={styles.taskActionIcons}>
          {activeGroup && (
            <>
              <Tooltip title="任务文件">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  aria-label="任务文件"
                  onClick={() => onOpenTaskDrawer("files")}
                >
                  <FolderOpen size={14} />
                </button>
              </Tooltip>
              <Tooltip title="任务共享记忆">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  aria-label="任务记忆"
                  onClick={() => onOpenTaskDrawer("memory")}
                >
                  <FileText size={14} />
                </button>
              </Tooltip>
              {canChannels && (
                <Tooltip title="外部渠道绑定">
                  <button
                    type="button"
                    className={styles.iconChipBtn}
                    aria-label="外部渠道"
                    onClick={() => onOpenTaskDrawer("channels")}
                  >
                    <Radio size={14} />
                  </button>
                </Tooltip>
              )}
              <Tooltip title="任务设置与自定义角色编排">
                <button
                  type="button"
                  className={styles.iconChipBtn}
                  aria-label="群设置"
                  onClick={onOpenTaskSettings}
                >
                  <Settings2 size={14} />
                </button>
              </Tooltip>
            </>
          )}
          {rightCollapsed && activeGroup && (
            <button
              type="button"
              className={styles.iconChipBtn}
              style={{
                borderColor: "var(--accent-blue)",
                color: "var(--accent-blue)",
                fontWeight: 600,
              }}
              onClick={onExpandRightPanel}
            >
              <PanelRightOpen size={14} />
              <span>
                展开交付物
                {curVer ? ` · v${curVer.version}` : ""}
              </span>
            </button>
          )}
        </div>
      </div>

      {activeGroup && (
        <div className={styles.pipelineBar}>
          {activeRoles.map((role, idx) => {
            const isDone =
              activeGroup.pipeline_stage === "awaiting_human" ||
              activeGroup.pipeline_stage === "approved" ||
              activeGroup.pipeline_stage === "halted" ||
              (liveExec.active && idx < liveExec.stageIndex) ||
              (activeGroup.pipeline_stage === "executing" && idx === 0);
            const isActive =
              (liveExec.active && idx === liveExec.stageIndex) ||
              (activeGroup.pipeline_stage === "executing" &&
                idx === Math.min(1, activeRoles.length - 1)) ||
              (activeGroup.pipeline_stage === "need_info" && idx === 0);
            return (
              <span
                key={role.agent_id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <span
                  className={`${styles.pipeStep} ${
                    isDone
                      ? styles.pipeDone
                      : isActive
                      ? styles.pipeActive
                      : ""
                  }`}
                >
                  {idx + 1}. {role.name} {isDone ? "✓" : ""}
                </span>
                <span className={styles.pipeArrow}>→</span>
              </span>
            );
          })}
          <span
            className={`${styles.pipeStep} ${
              activeGroup.pipeline_stage === "approved"
                ? styles.pipeDone
                : activeGroup.pipeline_stage === "halted"
                ? styles.pipeRed
                : activeGroup.pipeline_stage === "awaiting_human" ||
                  activeGroup.pipeline_stage === "need_info"
                ? styles.pipeWarn
                : ""
            }`}
          >
            {activeRoles.length + 1}. {activeStageMeta.label}
          </span>
        </div>
      )}

      <div className={styles.feed}>
        {!activeGroup ? (
          loading ? (
            <div style={{ padding: 12 }}>
              <Skeleton active paragraph={{ rows: 4 }} />
            </div>
          ) : (
            <div className={styles.emptyBox}>
              <div style={{ marginBottom: onOpenNewTask ? 10 : 0 }}>
                当前团队还没有交付任务，发起任务后 AI 团队将自动协同生成交付物。
              </div>
              {onOpenNewTask && (
                <Button type="primary" size="small" onClick={onOpenNewTask}>
                  + 新建交付任务
                </Button>
              )}
            </div>
          )
        ) : (
          <>
            {visibleMessages.map((msg, idx) => {
              const isAlert =
                msg.slot.includes("req_alert") ||
                msg.slot.startsWith("system:llm_error") ||
                msg.slot.startsWith("system:pipeline_error") ||
                msg.slot.startsWith("system:recovery");
              const isHalt = msg.slot.startsWith("halt:");
              const isHuman = msg.role === "user";
              return (
                <div key={msg.message_id} className={`${styles.msgItem} ${styles.msgEnter}`}>
                  <div className={styles.msgMeta}>
                    <span className={styles.msgSender}>{msg.sender_name}</span>
                    <span className={styles.msgTime}>{msg.time_label}</span>
                  </div>
                  <div
                    className={`${styles.bubble} ${
                      isAlert
                        ? styles.bubbleAlert
                        : isHalt
                        ? styles.bubbleHalt
                        : isHuman
                        ? styles.bubbleHuman
                        : ""
                    }`}
                  >
                    {renderMessageText(msg.text)}
                  </div>

                  {idx === citeAttachMsgIdx && groupCitations.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        marginTop: 4,
                      }}
                    >
                      {groupCitations.map((c) => {
                        const isStale = Boolean(
                          (c.requirement_id &&
                            staleReqSet.has(c.requirement_id)) ||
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
                              <span>
                                <strong>{c.owner_name}</strong> ·{" "}
                                {c.requirement_status === "revoked"
                                  ? "⚠️ 要求已撤回"
                                  : isStale
                                  ? `⚠️ 已修订 v${c.requirement_version}`
                                  : "已确认项目要求"}
                              </span>
                              <span
                                style={{
                                  color: "var(--accent-blue)",
                                  fontWeight: 600,
                                }}
                              >
                                {c.citation_code} · 查看原文溯源 ↗
                              </span>
                            </div>
                            <div className={styles.citeQuote}>
                              {c.quote_excerpt}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {liveExec.active && (
              <div className={styles.typingRow}>
                <span>
                  ⏳ 正在执行阶段 {liveExec.stageIndex + 1}/
                  {activeRoles.length}：
                  {activeRoles[liveExec.stageIndex]?.name || "工作 AI"}...
                </span>
                <Button size="small" type="link" onClick={onSkipLiveExec}>
                  跳过进度动画 ›
                </Button>
              </div>
            )}
            {!liveExec.active && activeGroup.pipeline_stage === "approved" && (
              <div className={styles.typingRow}>
                ✓ v{activeGroup.current_version} 已由负责人人工验收锁定归档。
              </div>
            )}
            {!liveExec.active && activeGroup.pipeline_stage === "halted" && (
              <div
                className={styles.typingRow}
                style={{
                  background: "var(--accent-red-bg)",
                  color: "var(--accent-red)",
                }}
              >
                🛑 已触发修订轮次/预算熔断保护，自动循环已停止，请负责人人工接管。
              </div>
            )}
            {!liveExec.active &&
              (activeGroup.pipeline_stage === "need_info" ||
                activeGroup.pipeline_stage === "executing") && (
                <div className={styles.typingRow}>
                  💡 在下方补充说明或上传资料后，角色流水线将自动生成新版交付物并提交待测试。
                </div>
              )}
            {!liveExec.active &&
              rightCollapsed &&
              activeGroup.pipeline_stage === "awaiting_human" &&
              taskCandidateExps.length > 0 && (
                <div
                  className={`${styles.typingRow} ${styles.typingRowClickable}`}
                  onClick={() => onJumpToRightTab("audit")}
                >
                  <span>
                    ✨ 本任务已提炼 {taskCandidateExps.length} 条待审核团队经验候选（未发布前不参与新任务匹配）
                  </span>
                  <strong style={{ color: "var(--accent-blue)" }}>
                    去审核 ›
                  </strong>
                </div>
              )}
          </>
        )}
      </div>

      {activeGroup && (
        <div className={styles.composer}>
          {activeGroup.pipeline_stage === "approved" ? (
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              当前版本已验收锁定；如需修改可点击右栏「退回重修」，或在此补充备注。
            </div>
          ) : (
            <div className={styles.composerToolbar}>
              <div className={styles.composerLeftBtns}>
                <label className={styles.miniBtn}>
                  📎 补充资料
                  <input
                    type="file"
                    accept=".txt,.md,.csv,.json"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const reader = new FileReader();
                      reader.onload = () =>
                        onSetPendingAttach({
                          name: f.name,
                          content: String(reader.result || ""),
                        });
                      reader.readAsText(f);
                    }}
                  />
                </label>
                {activeRoles.map((r) => (
                  <button
                    key={r.agent_id}
                    type="button"
                    className={styles.miniBtn}
                    onClick={() =>
                      onUpdateComposerText(
                        (composerText ? composerText + " " : "") + `@${r.name} `,
                      )
                    }
                  >
                    @{r.name}
                  </button>
                ))}
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={onOpenCitePicker}
                >
                  <MessageSquareQuote size={13} />+ 引用团队对话
                </button>
                <button
                  type="button"
                  className={styles.miniBtn}
                  onClick={onOpenRefDialog}
                >
                  <History size={13} />
                  跨 Bot 历史引用
                </button>
              </div>
              {pendingAttach && (
                <Tag
                  closable
                  color="blue"
                  onClose={() => onSetPendingAttach(null)}
                >
                  📎 {pendingAttach.name}
                </Tag>
              )}
            </div>
          )}
          <div className={styles.composerInputRow}>
            <textarea
              className={styles.composerTextarea}
              placeholder={`以 ${currentUserDisplayName} 身份补充要求或 @指定角色（Enter 发送，Shift+Enter 换行）...`}
              value={composerText}
              onChange={(e) => onUpdateComposerText(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229
                ) {
                  e.preventDefault();
                  onSendMessage();
                }
              }}
            />
            <button
              type="button"
              className={styles.btnPrimary}
              disabled={sendingMsg || (!composerText.trim() && !pendingAttach)}
              onClick={() => onSendMessage()}
            >
              {sendingMsg ? "发送中..." : "发送"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
