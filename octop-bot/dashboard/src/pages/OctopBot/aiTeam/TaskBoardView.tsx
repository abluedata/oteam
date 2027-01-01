import { useState } from "react";
import { Plus, Sparkles } from "lucide-react";
import type {
  AiTeamExperience,
  AiTeamHumanRequest,
  AiTeamRequirement,
  AiTeamTaskSummary,
  AiTeamUser,
  SopTemplate,
} from "../../../api/modules/octopBot";
import { SopTemplatesSection } from "./sopCanvas/SopTemplatesSection";
import { STARTER_EXAMPLES } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";
import {
  BoardCodeBadge,
  DecisionRequestCard,
  HumanAvatar,
  type DecisionRequestCardProps,
} from "./taskBoard/DecisionRequestCard";
import {
  PendingCollabTaskCard,
  PendingOwnerWaitingCard,
  TaskBoardCard,
  type TaskBoardCardProps,
} from "./taskBoard/TaskBoardCard";
import {
  deriveTaskBoardData,
  TaskBoardFilterBar,
  TaskBoardRecentRulesSection,
  type BoardStatusFilter,
  type RecentRuleItem,
  type TaskBoardFilterBarProps,
} from "./taskBoard/TaskBoardFilterBar";

export {
  BoardCodeBadge,
  DecisionRequestCard,
  HumanAvatar,
  PendingCollabTaskCard,
  PendingOwnerWaitingCard,
  TaskBoardCard,
  TaskBoardFilterBar,
  TaskBoardRecentRulesSection,
  type BoardStatusFilter,
  type DecisionRequestCardProps,
  type RecentRuleItem,
  type TaskBoardCardProps,
  type TaskBoardFilterBarProps,
};

export interface TaskBoardViewProps {
  currentUser: AiTeamUser | null;
  users: AiTeamUser[];
  tasks: AiTeamTaskSummary[];
  activeGroup: AiTeamTaskSummary | null;
  humanRequests: AiTeamHumanRequest[];
  pendingCollaborations: AiTeamTaskSummary[];
  requirements: AiTeamRequirement[];
  experiences: AiTeamExperience[];
  sopTemplates?: SopTemplate[];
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
  onOpenSopStudio?: (sopId: string | null) => void;
  onLaunchWithSop?: (sop: SopTemplate) => void;
  onOpenSopLibrary?: () => void;
}

function TaskBoardEmptyOnboarding({
  onOpenNewTask,
  sopTemplates,
  onOpenSopStudio,
  onLaunchWithSop,
}: {
  onOpenNewTask: (prefillPrompt?: string) => void;
  sopTemplates?: SopTemplate[];
  onOpenSopStudio?: (sopId: string | null) => void;
  onLaunchWithSop?: (sop: SopTemplate) => void;
}) {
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
              <span>发布任务</span>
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

          {onOpenSopStudio && onLaunchWithSop && (
            <SopTemplatesSection
              templates={sopTemplates ?? []}
              compact
              onCreateNew={() => onOpenSopStudio(null)}
              onOpenStudio={(id) => onOpenSopStudio(id)}
              onLaunchWithSop={onLaunchWithSop}
            />
          )}
        </div>
      </div>
    </section>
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
  sopTemplates = [],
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
  onOpenSopStudio,
  onLaunchWithSop,
  onOpenSopLibrary,
}: TaskBoardViewProps) {
  const [confirmingGid, setConfirmingGid] = useState<string | null>(null);
  const [onlySopFilter, setOnlySopFilter] = useState(false);
  const myId = currentUser?.id ?? 0;

  const {
    myPendingReqs,
    filteredPendingReqs,
    filteredCollabTasks,
    filteredOwnerWaitingTasks,
    pendingCount,
    filteredTasks,
    filterCounts,
    displayTaskCount,
    recentRules,
  } = deriveTaskBoardData({
    tasks,
    humanRequests,
    pendingCollaborations,
    requirements,
    experiences,
    boardStatusFilter,
    onlySopFilter,
    myId,
    searchQuery,
  });

  const findUserName = (uid?: number) => {
    if (!uid) return "成员";
    const found = users.find((u) => u.id === uid);
    return found?.display_name || found?.username || "成员";
  };

  if (tasks.length === 0 && myPendingReqs.length === 0) {
    return (
      <TaskBoardEmptyOnboarding
        onOpenNewTask={onOpenNewTask}
        sopTemplates={sopTemplates}
        onOpenSopStudio={onOpenSopStudio}
        onLaunchWithSop={onLaunchWithSop}
      />
    );
  }

  return (
    <section className={`${styles.boardWrap} ${styles.viewEnter}`}>
      <div className={styles.boardScroll}>
        {/* 所有团队任务 */}
        <section>
          <TaskBoardFilterBar
            boardStatusFilter={boardStatusFilter}
            filterCounts={filterCounts}
            showArchived={showArchived}
            onlySopFilter={onlySopFilter}
            displayTaskCount={displayTaskCount}
            onToggleShowArchived={onToggleShowArchived}
            onToggleOnlySop={
              tasks.some((t) => Boolean(t.sop_summary))
                ? setOnlySopFilter
                : undefined
            }
            onChangeFilter={onChangeFilter}
          />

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

                  {filteredCollabTasks.map((t) => (
                    <PendingCollabTaskCard
                      key={t.group_id}
                      task={t}
                      myId={myId}
                      currentUser={currentUser}
                      confirming={confirmingGid === t.group_id}
                      onSelectTask={onSelectTask}
                      onQuickConfirm={(gid) => {
                        setConfirmingGid(gid);
                        void onQuickConfirmCollaborator(gid).finally(() =>
                          setConfirmingGid(null),
                        );
                      }}
                    />
                  ))}

                  {filteredOwnerWaitingTasks.map((t) => (
                    <PendingOwnerWaitingCard
                      key={t.group_id}
                      task={t}
                      canManageLlm={canManageLlm}
                      onSelectTask={onSelectTask}
                    />
                  ))}
                </>
              )
            ) : filteredTasks.length === 0 ? (
              <div className={styles.emptyBox} style={{ gridColumn: "1 / -1" }}>
                当前筛选下暂无任务
              </div>
            ) : (
              filteredTasks.map((task) => (
                <TaskBoardCard
                  key={task.group_id}
                  task={task}
                  selected={activeGroup?.group_id === task.group_id}
                  findUserName={findUserName}
                  onSelectTask={onSelectTask}
                />
              ))
            )}
          </div>
        </section>

        {/* Section 2: 团队 SOP 画布模板 */}
        {onOpenSopStudio && onLaunchWithSop && (
          <SopTemplatesSection
            templates={sopTemplates}
            compact
            onCreateNew={() => onOpenSopStudio(null)}
            onOpenStudio={(id) => onOpenSopStudio(id)}
            onLaunchWithSop={onLaunchWithSop}
            onOpenAll={onOpenSopLibrary}
          />
        )}

        {/* Section 3: 最近新增的团队要求 */}
        <TaskBoardRecentRulesSection
          recentRules={recentRules}
          onJumpToRules={onJumpToRules}
        />
      </div>
    </section>
  );
}
