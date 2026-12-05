import { useState } from "react";
import { Check, Folder, GitBranch, Plus, Server, Sparkles } from "lucide-react";
import { motion } from "motion/react";
import type {
  AiTeamExperience,
  AiTeamHumanRequest,
  AiTeamRequirement,
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../api/modules/octopBot";
import {
  avatarColorForUser,
  initialForName,
  STARTER_EXAMPLES,
  taskStatusMeta,
} from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";
import codeStyles from "./CodeSourcePicker.module.less";

export type BoardStatusFilter = "pending" | "in_progress" | "approved";

function BoardCodeBadge({
  codeSource,
}: {
  codeSource?: AiTeamTaskSummary["code_source"];
}) {
  if (!codeSource) return null;
  const titleParts = [`代码项目：${codeSource.name}`];
  if (codeSource.branch) titleParts.push(`分支：${codeSource.branch}`);
  if (codeSource.subdirectory) {
    titleParts.push(`范围：${codeSource.subdirectory}`);
  }
  return (
    <span
      className={codeStyles.boardCodeChip}
      data-testid="board-code-badge"
      title={titleParts.join("；")}
    >
      {codeSource.source_type === "local_dir" ? (
        <Folder size={11} />
      ) : codeSource.source_type === "server_dir" ? (
        <Server size={11} />
      ) : (
        <GitBranch size={11} />
      )}
      <span>
        {codeSource.name}
        {codeSource.branch ? ` · ${codeSource.branch}` : ""}
      </span>
    </span>
  );
}

export interface TaskBoardViewProps {
  currentUser: AiTeamUser | null;
  users: AiTeamUser[];
  tasks: AiTeamTaskSummary[];
  activeGroup: AiTeamTaskSummary | null;
  humanRequests: AiTeamHumanRequest[];
  pendingCollaborations: AiTeamTaskSummary[];
  requirements: AiTeamRequirement[];
  experiences: AiTeamExperience[];
  boardStatusFilter: BoardStatusFilter;
  canManageLlm?: boolean;
  showArchived?: boolean;
  searchQuery?: string;
  onToggleShowArchived?: (next: boolean) => void;
  onChangeFilter: (next: BoardStatusFilter) => void;
  onSelectTask: (groupId: string) => void;
  onQuickConfirmCollaborator: (groupId: string) => Promise<void>;
  onReplyHumanRequest: (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => Promise<void>;
  canSaveAsRule?: boolean;
  onJumpToRules?: () => void;
  onOpenNewTask: (prefillPrompt?: string) => void;
}

export function HumanAvatar({
  userId,
  name,
  roleTitle,
  size = "sm",
}: {
  userId?: number | null;
  name?: string;
  roleTitle?: string;
  size?: "sm" | "md" | "lg";
}) {
  const cls =
    size === "sm"
      ? styles.hAvatarSm
      : size === "lg"
      ? styles.hAvatarLg
      : styles.hAvatar;
  return (
    <span
      className={cls}
      style={{ background: avatarColorForUser(userId, name) }}
      title={roleTitle ? `${name || "成员"} · ${roleTitle}` : name || "成员"}
    >
      {initialForName(name)}
    </span>
  );
}

export function DecisionRequestCard({
  req,
  inFeed = false,
  canSaveAsRule = true,
  onOpenTask,
  onReply,
}: {
  req: AiTeamHumanRequest;
  inFeed?: boolean;
  canSaveAsRule?: boolean;
  onOpenTask?: (groupId: string) => void;
  onReply: (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => Promise<void>;
}) {
  const [customAns, setCustomAns] = useState("");
  const [saveAsRule, setSaveAsRule] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const submitAnswer = async (val: string) => {
    const clean = val.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await onReply(req.request_id, clean, canSaveAsRule ? saveAsRule : false);
      setCustomAns("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={styles.boardCardStatic}
      style={inFeed ? { maxWidth: 640 } : undefined}
    >
      <div className={styles.boardCardAccent} />
      <div className={styles.boardCardBody}>
        <div className={styles.boardCardHead}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              fontSize: 12.5,
              color: "var(--text-secondary)",
              minWidth: 0,
            }}
          >
            <HumanAvatar userId={req.from_user_id} name={req.from_user_name} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              <strong style={{ color: "var(--text-primary)" }}>
                {req.from_user_name}
              </strong>
              {req.task_title
                ? ` 的《${req.task_title}》请你确认`
                : " 请你确认"}
            </span>
          </div>
          {!inFeed && onOpenTask && (
            <button
              type="button"
              className={styles.iconChipBtn}
              onClick={() => onOpenTask(req.group_id)}
            >
              看任务 ›
            </button>
          )}
        </div>

        <div className={styles.decisionQ}>{req.question}</div>
        {!inFeed && req.context && (
          <div className={styles.decisionCtx}>{req.context}</div>
        )}

        {req.options && req.options.length > 0 && (
          <div className={styles.decisionOpts}>
            {req.options.map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={submitting}
                className={styles.decisionOptBtn}
                onClick={() => void submitAnswer(opt)}
              >
                <span>{opt}</span>
                <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  选这个
                </span>
              </button>
            ))}
          </div>
        )}

        <div
          className={styles.decisionCustomRow}
          style={!inFeed ? { marginTop: "auto", paddingTop: 2 } : undefined}
        >
          <input
            type="text"
            className={styles.textInputInline}
            placeholder="或者写一句你的决定…"
            value={customAns}
            onChange={(e) => setCustomAns(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && customAns.trim()) {
                e.preventDefault();
                void submitAnswer(customAns);
              }
            }}
          />
          <button
            type="button"
            disabled={submitting || !customAns.trim()}
            className={`${styles.btnPrimary} ${styles.btnSm}`}
            onClick={() => void submitAnswer(customAns)}
          >
            确认
          </button>
        </div>

        {canSaveAsRule && (
          <label className={styles.checkLabel}>
            <input
              type="checkbox"
              checked={saveAsRule}
              onChange={(e) => setSaveAsRule(e.target.checked)}
            />
            <span>同时记为团队要求，以后自动按此执行</span>
          </label>
        )}
      </div>
      {!inFeed && (
        <div className={styles.boardCardFoot}>
          <span>关联任务：{req.task_title || "团队协作决策"}</span>
          {onOpenTask ? (
            <button
              type="button"
              className={styles.linkInlineBtn}
              onClick={() => onOpenTask(req.group_id)}
            >
              进入任务 ›
            </button>
          ) : (
            <span className={styles.boardCardEnter}>待你决定</span>
          )}
        </div>
      )}
    </div>
  );
}

export function TaskBoardView({
  currentUser,
  users,
  tasks,
  activeGroup,
  humanRequests,
  pendingCollaborations,
  requirements,
  experiences,
  boardStatusFilter,
  canManageLlm = false,
  showArchived = false,
  searchQuery = "",
  onToggleShowArchived,
  onChangeFilter,
  onSelectTask,
  onQuickConfirmCollaborator,
  onReplyHumanRequest,
  canSaveAsRule = true,
  onJumpToRules,
  onOpenNewTask,
}: TaskBoardViewProps) {
  const [confirmingGid, setConfirmingGid] = useState<string | null>(null);
  const myId = currentUser?.id ?? 0;
  const q = searchQuery.trim().toLowerCase();

  const archivedTaskIds = new Set(
    tasks.filter((t) => Boolean(t.archived_at)).map((t) => t.group_id),
  );
  const myPendingReqs = humanRequests.filter(
    (r) =>
      r.status === "pending" &&
      r.target_user_id === myId &&
      !archivedTaskIds.has(r.group_id),
  );
  const reqGroupIds = new Set(myPendingReqs.map((r) => r.group_id));

  const derivedCollabs =
    pendingCollaborations.length > 0
      ? pendingCollaborations
      : tasks.filter(
          (t) =>
            !t.archived_at &&
            t.pipeline_stage === "awaiting_human" &&
            (t.collaborators ?? []).some(
              (c) => c.user_id === myId && c.status !== "confirmed",
            ),
        );
  const myCollabTasks = derivedCollabs.filter(
    (t) => !reqGroupIds.has(t.group_id),
  );
  myCollabTasks.forEach((t) => reqGroupIds.add(t.group_id));

  const myOwnerWaitingTasks = tasks.filter((t) => {
    if (t.archived_at || reqGroupIds.has(t.group_id)) return false;
    const approverId = t.approver_user_id ?? t.owner_user_id;
    const creatorId = t.creator_user_id ?? t.owner_user_id;
    if (t.pipeline_stage === "paused") {
      return approverId === myId || creatorId === myId;
    }
    if (approverId !== myId) return false;
    if (
      t.pipeline_stage === "need_info" ||
      t.pipeline_stage === "error" ||
      t.pipeline_stage === "exec_stopped" ||
      t.pipeline_stage === "exec_countdown" ||
      Boolean(t.conflict)
    ) {
      return true;
    }
    if (t.pipeline_stage === "awaiting_human") {
      const hasUnconfirmed = (t.collaborators ?? []).some(
        (c) => c.status !== "confirmed",
      );
      const hasPendingReqs = humanRequests.some(
        (r) => r.group_id === t.group_id && r.status === "pending",
      );
      return !hasUnconfirmed && !hasPendingReqs;
    }
    return false;
  });

  const visibleTasks = tasks.filter((t) => {
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      (t.goal || "").toLowerCase().includes(q) ||
      (t.owner_name || "").toLowerCase().includes(q) ||
      (t.creator_name || "").toLowerCase().includes(q) ||
      (t.code_source?.name || "").toLowerCase().includes(q) ||
      (t.code_source?.branch || "").toLowerCase().includes(q)
    );
  });
  const visibleTaskIds = new Set(visibleTasks.map((t) => t.group_id));

  const filteredPendingReqs = myPendingReqs.filter((r) => {
    if (!q) return true;
    return (
      visibleTaskIds.has(r.group_id) ||
      (r.task_title || "").toLowerCase().includes(q) ||
      r.question.toLowerCase().includes(q) ||
      (r.from_user_name || "").toLowerCase().includes(q)
    );
  });
  const filteredCollabTasks = myCollabTasks.filter((t) =>
    visibleTaskIds.has(t.group_id),
  );
  const filteredOwnerWaitingTasks = myOwnerWaitingTasks.filter((t) =>
    visibleTaskIds.has(t.group_id),
  );
  const pendingCount =
    filteredPendingReqs.length +
    filteredCollabTasks.length +
    filteredOwnerWaitingTasks.length;

  const inProgressTasks = visibleTasks.filter((t) => {
    const isCollab = (t.collaborators ?? []).some((c) => c.user_id === myId);
    const approverId = t.approver_user_id ?? t.owner_user_id;
    const creatorId = t.creator_user_id ?? t.owner_user_id;
    return (
      t.pipeline_stage !== "approved" &&
      (approverId === myId || creatorId === myId || isCollab)
    );
  });
  const approvedTasks = visibleTasks.filter(
    (t) => t.pipeline_stage === "approved",
  );

  const filteredTasks =
    boardStatusFilter === "approved"
      ? approvedTasks
      : boardStatusFilter === "in_progress"
      ? inProgressTasks
      : [];

  const filterCounts: Record<BoardStatusFilter, number> = {
    pending: pendingCount,
    in_progress: inProgressTasks.length,
    approved: approvedTasks.length,
  };

  const displayTaskCount =
    boardStatusFilter === "pending" ? pendingCount : filteredTasks.length;

  const recentRules = [
    ...requirements
      .filter((r) => r.status === "active")
      .map((r) => ({
        id: `req:${r.req_id}`,
        kindLabel: "团队要求",
        authorId: r.confirmed_by,
        authorName: r.confirmed_by_name || "团队成员",
        title: r.title,
        statement: r.statement,
        usedCount: r.used_task_count ?? 0,
      })),
    ...experiences
      .filter((e) => e.status === "published")
      .map((e) => ({
        id: `exp:${e.exp_id}`,
        kindLabel: "总结的经验",
        authorId: e.author_user_id,
        authorName: e.author_name || e.reviewed_by_name || "团队成员",
        title: e.title,
        statement: e.action_steps || e.applicable_when,
        usedCount: e.used_task_count ?? 0,
      })),
  ].slice(0, 3);

  const findUserName = (uid?: number) => {
    if (!uid) return "成员";
    const found = users.find((u) => u.id === uid);
    return found?.display_name || found?.username || "成员";
  };

  if (tasks.length === 0 && myPendingReqs.length === 0) {
    return (
      <section className={`${styles.boardWrap} ${styles.viewEnter}`}>
        <div className={styles.centerStage}>
          <div
            style={{
              width: "100%",
              maxWidth: 700,
              display: "flex",
              flexDirection: "column",
              gap: 18,
            }}
          >
            <div style={{ textAlign: "center" }}>
              <h2 style={{ fontSize: 21, fontWeight: 700, margin: 0 }}>
                把一件事交给 AI 团队
              </h2>
              <p
                style={{
                  fontSize: 13.5,
                  color: "var(--text-secondary)",
                  marginTop: 6,
                }}
              >
                提出需求后，AI
                会自动邀请相关同事一起修改和确认（也可指定他人最终确认），大家确认前不会自己直接通过。
              </p>
              <button
                type="button"
                data-tour-target="board-new-task-btn"
                className={styles.btnPrimary}
                style={{ marginTop: 12 }}
                onClick={() => onOpenNewTask()}
              >
                <Plus size={15} />
                <span>新建任务</span>
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: "var(--text-muted)",
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <Sparkles size={14} />
                <span>点一个示例快速发起任务</span>
              </div>
              <div className={styles.examplesGrid}>
                {STARTER_EXAMPLES.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    className={styles.exampleCard}
                    onClick={() => onOpenNewTask(ex.prompt)}
                  >
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: ex.toneColor,
                      }}
                    >
                      {ex.tag}
                    </span>
                    <span style={{ fontSize: 13.5, fontWeight: 700 }}>
                      {ex.title}
                    </span>
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        lineHeight: 1.5,
                      }}
                    >
                      {ex.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={`${styles.boardWrap} ${styles.viewEnter}`}>
      <div className={styles.boardScroll}>
        {/* 所有团队任务 */}
        <section>
          <div className={styles.boardFilterRowInline}>
            <div className={styles.boardFilterLeft}>
              <span className={styles.boardSectionTitle}>所有团队任务</span>
              <div className={styles.boardSegmentedTrack}>
                {(
                  [
                    ["pending", "待处理"],
                    ["in_progress", "进行中"],
                    ["approved", "已完成"],
                  ] as const
                ).map(([key, label]) => {
                  const active = boardStatusFilter === key;
                  const count = filterCounts[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-label={label}
                      className={`${styles.boardSegBtn} ${
                        active ? styles.boardSegBtnActive : ""
                      }`}
                      onClick={() => onChangeFilter(key)}
                    >
                      {active && (
                        <motion.span
                          layoutId="board-filter-pill"
                          className={styles.boardSegActiveBg}
                          transition={{
                            type: "spring",
                            stiffness: 520,
                            damping: 38,
                          }}
                        />
                      )}
                      <span className={styles.filterLabelText}>{label}</span>
                      {count > 0 && (
                        <span
                          aria-hidden="true"
                          className={`${styles.filterCountBadge} ${
                            active ? styles.filterCountBadgeActive : ""
                          }`}
                        >
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className={styles.boardFilterRight}>
              {onToggleShowArchived && (
                <button
                  type="button"
                  className={`${styles.boardFilterPill} ${
                    showArchived ? styles.boardFilterPillActive : ""
                  }`}
                  onClick={() => onToggleShowArchived(!showArchived)}
                >
                  {showArchived ? "隐藏已归档" : "显示已归档"}
                </button>
              )}
              <span className={styles.boardSectionSub}>
                共 {displayTaskCount} 个团队任务
              </span>
            </div>
          </div>

          <div className={styles.boardGridSection}>
            {boardStatusFilter === "pending" ? (
              pendingCount === 0 ? (
                <div
                  className={styles.emptyBox}
                  style={{ gridColumn: "1 / -1" }}
                >
                  当前暂无待处理任务
                </div>
              ) : (
                <>
                  {filteredPendingReqs.map((req) => (
                    <DecisionRequestCard
                      key={req.request_id}
                      req={req}
                      canSaveAsRule={canSaveAsRule}
                      onOpenTask={onSelectTask}
                      onReply={onReplyHumanRequest}
                    />
                  ))}

                  {filteredCollabTasks.map((t) => {
                    const creatorName = t.creator_name || t.owner_name;
                    const approverName = t.approver_name || t.owner_name;
                    const myCol = (t.collaborators ?? []).find(
                      (c) => c.user_id === myId,
                    );
                    const verNum = t.current_version || 1;
                    return (
                      <div key={t.group_id} className={styles.boardCardStatic}>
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
                                userId={t.creator_user_id ?? t.owner_user_id}
                                name={creatorName}
                              />
                              <span>
                                <strong
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {creatorName}
                                </strong>{" "}
                                发起 · 请你一起确认（第 {verNum} 版）
                              </span>
                            </div>
                            <span
                              className={`${styles.statusPill} ${styles.pillAmber}`}
                            >
                              待处理
                            </span>
                          </div>
                          <div className={styles.decisionQ}>{t.name}</div>
                          {t.code_source && (
                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                gap: 6,
                              }}
                            >
                              <BoardCodeBadge codeSource={t.code_source} />
                            </div>
                          )}
                          <div className={styles.decisionCtx}>
                            你需要重点看：
                            {myCol?.focus ||
                              currentUser?.responsibility ||
                              "核对本岗位相关内容"}
                          </div>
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
                              onClick={() => onSelectTask(t.group_id)}
                            >
                              进入修改方案
                            </button>
                            <button
                              type="button"
                              disabled={confirmingGid === t.group_id}
                              className={`${styles.btnPrimary} ${styles.btnSm}`}
                              onClick={() => {
                                setConfirmingGid(t.group_id);
                                void onQuickConfirmCollaborator(
                                  t.group_id,
                                ).finally(() => setConfirmingGid(null));
                              }}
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
                            onClick={() => onSelectTask(t.group_id)}
                          >
                            看详情 ›
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {filteredOwnerWaitingTasks.map((t) => {
                    const verNum = t.current_version || 1;
                    const stage = t.pipeline_stage;
                    const desc =
                      stage === "exec_stopped"
                        ? `已由${
                            t.execution?.stopped_by_name || "成员"
                          }紧急停止 AI 执行，等你撤回并退回修改`
                        : stage === "exec_countdown"
                        ? `AI 将在 ${
                            t.execution?.countdown_left ?? 8
                          } 秒后开始执行，点错可进入立即撤销`
                        : t.conflict
                        ? `大家意见不一致（${t.conflict.topic}），等你一起选定方案`
                        : stage === "need_info"
                        ? "AI 需要你补充关键信息后即可出初稿"
                        : stage === "paused"
                        ? t.current_version > 0
                          ? `本轮改稿已暂停（当前第 ${verNum} 版），可进入继续任务或补充修改意见`
                          : "任务已暂停，可进入继续任务或补充说明"
                        : stage === "error"
                        ? canManageLlm
                          ? `AI 未能生成方案（${
                              t.error_message || "请检查模型连接"
                            }），点击进入检查或重试`
                          : `AI 未能生成方案（${
                              t.error_message || "模型连接失败"
                            }），请联系管理员检查模型连接，完成后进入重试`
                        : `参与人都已确认，第 ${verNum} 版等你确认并交给 AI 执行`;
                    const isRed =
                      stage === "error" ||
                      stage === "exec_stopped" ||
                      Boolean(t.conflict);

                    return (
                      <button
                        key={t.group_id}
                        type="button"
                        className={styles.boardCard}
                        onClick={() => onSelectTask(t.group_id)}
                      >
                        <div
                          className={`${styles.boardCardAccent} ${
                            isRed
                              ? styles.boardCardAccentRed
                              : styles.boardCardAccentAmber
                          }`}
                        />
                        <div className={styles.boardCardBody}>
                          <div className={styles.boardCardHead}>
                            <span className={styles.boardCardTitle}>
                              {t.name}
                            </span>
                            <span
                              className={`${styles.statusPill} ${
                                isRed ? styles.pillRed : styles.pillAmber
                              }`}
                            >
                              待处理
                            </span>
                          </div>
                          <div className={styles.decisionCtx}>{desc}</div>
                          {t.code_source && (
                            <div
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                gap: 6,
                              }}
                            >
                              <BoardCodeBadge codeSource={t.code_source} />
                            </div>
                          )}
                        </div>
                        <div className={styles.boardCardFoot}>
                          <span>
                            最终确认：{t.approver_name || t.owner_name}
                          </span>
                          <span className={styles.boardCardEnter}>
                            打开处理 ›
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </>
              )
            ) : filteredTasks.length === 0 ? (
              <div className={styles.emptyBox} style={{ gridColumn: "1 / -1" }}>
                当前筛选下暂无任务
              </div>
            ) : (
              filteredTasks.map((task) => {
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
                const confirmedCnt = collabs.filter(
                  (c) => c.status === "confirmed",
                ).length;
                const hasDraft = (task.current_version || 0) > 0;
                const refCount = task.referenced_rules_count ?? 0;
                const authorIds = task.applied_author_ids ?? [];
                const selected = activeGroup?.group_id === task.group_id;

                return (
                  <button
                    key={task.group_id}
                    type="button"
                    className={`${styles.boardCard} ${
                      selected ? styles.boardCardSelected : ""
                    }`}
                    onClick={() => onSelectTask(task.group_id)}
                  >
                    <div
                      className={`${styles.boardCardAccent} ${accentCls}`.trim()}
                    />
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
                          <span className={styles.boardCardTitle}>
                            {task.name}
                          </span>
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

                      <div className={styles.relayStrip}>
                        <span
                          className={`${styles.pipeStep} ${styles.pipeDone}`}
                        >
                          ✓ {creatorName}提出
                        </span>
                        <span className={styles.pipeArrow}>→</span>
                        <span
                          className={`${styles.pipeStep} ${
                            task.pipeline_stage === "paused"
                              ? styles.pipeWarn
                              : hasDraft
                              ? styles.pipeDone
                              : styles.pipeActive
                          }`}
                        >
                          {task.pipeline_stage === "paused"
                            ? hasDraft
                              ? `本轮改稿已暂停 · 当前第 ${task.current_version} 版`
                              : "AI 起草已暂停"
                            : hasDraft
                            ? "✓ AI 初稿"
                            : "AI 起草中"}
                        </span>
                        <span className={styles.pipeArrow}>→</span>
                        {collabs.length > 0 && (
                          <>
                            <span
                              className={`${styles.pipeStep} ${
                                confirmedCnt === collabs.length
                                  ? styles.pipeDone
                                  : styles.pipeWarn
                              }`}
                            >
                              确认 {confirmedCnt}/{collabs.length}
                            </span>
                            <span className={styles.pipeArrow}>→</span>
                          </>
                        )}
                        <span
                          className={`${styles.pipeStep} ${
                            task.pipeline_stage === "approved"
                              ? styles.pipeDone
                              : confirmedCnt === collabs.length &&
                                !task.conflict
                              ? styles.pipeWarn
                              : ""
                          }`}
                        >
                          {task.pipeline_stage === "approved"
                            ? `✓ ${approverName}已完成`
                            : `待${approverName}确认`}
                        </span>
                      </div>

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
                      <span className={styles.boardCardEnter}>进入修改 ›</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Section 3: 最近新增的团队要求 */}
        <section>
          <div className={styles.boardSectionHead}>
            <span className={styles.boardSectionTitle}>最近新增的团队要求</span>
            <span className={styles.boardSectionSub}>
              AI 会遵循已生效的团队要求，并参考相关经验
            </span>
          </div>
          {recentRules.length === 0 ? (
            <div
              className={styles.boardCardStatic}
              style={{
                padding: "14px 18px",
                color: "var(--text-secondary)",
                fontSize: 13,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <span>暂无生效中的团队要求或总结的经验。</span>
              {onJumpToRules && (
                <button
                  type="button"
                  className={styles.linkInlineBtn}
                  onClick={onJumpToRules}
                >
                  查看团队要求 ›
                </button>
              )}
            </div>
          ) : (
            <div className={styles.boardGridSection}>
              {recentRules.map((item) => (
                <div
                  key={item.id}
                  className={styles.expCard}
                  style={{ cursor: onJumpToRules ? "pointer" : "default" }}
                  onClick={onJumpToRules}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                      }}
                    >
                      <HumanAvatar
                        userId={item.authorId}
                        name={item.authorName}
                      />
                      <strong style={{ fontSize: 12.5 }}>
                        {item.authorName} · {item.kindLabel}
                      </strong>
                    </div>
                    <span
                      className={`${styles.statusPill} ${styles.pillGreen}`}
                    >
                      生效中
                    </span>
                  </div>
                  <div style={{ fontSize: 13.5, fontWeight: 700 }}>
                    {item.title}
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "var(--text-secondary)",
                      lineHeight: 1.55,
                      flex: 1,
                    }}
                  >
                    {item.statement}
                  </div>
                  <div className={styles.expCardFoot}>
                    <span>已有 {item.usedCount} 个任务自动按此执行</span>
                    {onJumpToRules && (
                      <span className={styles.boardCardEnter}>查看 ›</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
