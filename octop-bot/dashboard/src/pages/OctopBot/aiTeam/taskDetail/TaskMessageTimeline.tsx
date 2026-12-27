import { Fragment } from "react";
import { Sparkles } from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamGroupCitation,
  AiTeamGroupMessage,
  AiTeamHumanRequest,
  AiTeamTaskSummary,
} from "../../../../api/modules/octopBot";
import { DeliverableMarkdown } from "../DeliverableMarkdown";
import { HumanAvatar } from "../TaskBoardView";
import { ExecutorHandoffCard } from "./ExecutorHandoffCard";
import { AiRoleAvatar } from "./TaskRoleAvatar";
import { TaskTimelineStatusCards } from "./TaskTimelineCards";
import {
  aiRoleBadgeMeta,
  NEED_INFO_QUICK_ANSWERS,
  type QaStreamingState,
} from "./taskDetailHelpers";
import styles from "../../AiTeamWorkspace.module.less";

export interface TaskMessageTimelineProps {
  loading: boolean;
  currentUserId: number;
  currentUserDisplayName: string;
  activeGroup: AiTeamTaskSummary | null;
  curVer: AiTeamDeliverableVersion | null;
  streamingDraft?: string;
  stage: string | undefined;
  isWorking: boolean;
  isQaBusy: boolean;
  canToggleQaMode: boolean;
  canManage: boolean;
  canManageLlm: boolean;
  canSaveAsRule: boolean;
  rightCollapsed: boolean;
  sendingMsg: boolean;
  versions: AiTeamDeliverableVersion[];
  messages: AiTeamGroupMessage[];
  groupCitations: AiTeamGroupCitation[];
  taskPendingReqs: AiTeamHumanRequest[];
  qaStreaming: QaStreamingState | null;
  onOpenNewTask?: () => void;
  onOpenCiteDrawer: (msgPk: number) => void;
  onFocusDeliverable?: (version?: number) => void;
  onOpenTaskFile?: (path?: string | null) => void;
  onAdoptQaAsRevision?: (answerText: string) => void;
  onChangeComposerMode?: (mode: "ask" | "revise") => void;
  onFocusComposer: () => void;
  onUpdateComposerText: (next: string) => void;
  onResolveConflict: (chosenOption: string) => Promise<void>;
  onReplyHumanRequest: (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => Promise<void>;
  onOpenLlmConfig: () => void;
  onRetryTask: () => Promise<void>;
}

export function TaskMessageTimeline({
  loading,
  currentUserId,
  currentUserDisplayName,
  activeGroup,
  curVer,
  streamingDraft = "",
  stage,
  isWorking,
  isQaBusy,
  canToggleQaMode,
  canManage,
  canManageLlm,
  canSaveAsRule,
  rightCollapsed,
  sendingMsg,
  versions,
  messages,
  groupCitations,
  taskPendingReqs,
  qaStreaming,
  onOpenNewTask,
  onOpenCiteDrawer,
  onFocusDeliverable,
  onOpenTaskFile,
  onAdoptQaAsRevision,
  onChangeComposerMode,
  onFocusComposer,
  onUpdateComposerText,
  onResolveConflict,
  onReplyHumanRequest,
  onOpenLlmConfig,
  onRetryTask,
}: TaskMessageTimelineProps) {
  const renderModelConfigText = (text: string) => {
    if (!canManageLlm || !text.includes("检查模型配置")) {
      return text;
    }
    const parts = text.split("检查模型配置");
    return parts.map((part, idx) => (
      <Fragment key={idx}>
        {part}
        {idx < parts.length - 1 && (
          <button
            type="button"
            className={styles.linkInlineBtn}
            style={{
              display: "inline",
              padding: 0,
              margin: "0 1px",
              textDecoration: "underline",
              fontWeight: 600,
            }}
            onClick={onOpenLlmConfig}
          >
            检查模型配置
          </button>
        )}
      </Fragment>
    ));
  };

  // A pre-upgrade stream can be shown unambiguously only for the first, sole handoff.
  const firstDraft =
    versions.length === 0 &&
    (stage === "executing" || stage === "checking") &&
    messages.filter((m) => m.slot.endsWith(":executor")).length === 1;
  return (
    <div className={styles.feed}>
      {!activeGroup ? (
        loading ? (
          <div className={styles.emptyBox}>正在加载任务协作内容…</div>
        ) : (
          <div className={styles.emptyBox}>
            <div style={{ marginBottom: onOpenNewTask ? 10 : 0 }}>
              还没有选择任务，可以先从看板打开或新建一个团队任务。
            </div>
            {onOpenNewTask && (
              <button
                type="button"
                className={`${styles.btnPrimary} ${styles.btnSm}`}
                onClick={onOpenNewTask}
              >
                新建任务
              </button>
            )}
          </div>
        )
      ) : (
        <>
          {messages.map((msg) => {
            const isHuman = msg.role === "user";
            const isErrorMsg =
              msg.slot.startsWith("system:llm_error") ||
              msg.slot.startsWith("system:pipeline_error") ||
              msg.slot.startsWith("system:qa_error");
            const isQaQuestion = msg.slot === "human:question";
            const isReviseMsg = msg.slot === "human:reject";
            const isQaAnswer = msg.slot === "qa:answer";
            const isExecutorHandoff =
              !isHuman &&
              !isErrorMsg &&
              msg.slot.endsWith(":executor") &&
              msg.text.includes("已完成交付物正文");
            const handoff = isExecutorHandoff
              ? versions.find((v) => v.version === msg.handoff_version)
              : undefined;
            const live = !handoff && (msg.handoff_active ?? firstDraft);
            const isMe =
              isHuman &&
              (msg.sender_user_id === currentUserId ||
                msg.sender_name === currentUserDisplayName);
            const isNeedInfoPrompt =
              !isHuman &&
              stage === "need_info" &&
              msg.message_id === messages[messages.length - 1]?.message_id;

            const roleTag = !isHuman
              ? aiRoleBadgeMeta(msg.agent_id, msg.sender_name, msg.slot)
              : null;

            return (
              <div
                key={msg.message_id}
                className={`${styles.msgItem} ${styles.msgHangRow} ${styles.msgEnter}`}
              >
                <div className={styles.msgAvatarCol}>
                  {isHuman ? (
                    <HumanAvatar
                      userId={msg.sender_user_id}
                      name={msg.sender_name}
                      roleTitle={msg.sender_role_title}
                      size="md"
                    />
                  ) : (
                    <AiRoleAvatar
                      agentId={msg.agent_id}
                      senderName={msg.sender_name}
                      slot={msg.slot}
                    />
                  )}
                </div>

                <div className={styles.msgBodyCol}>
                  <div className={styles.msgMeta}>
                    <span className={styles.msgSender}>
                      {msg.sender_name}
                      {isHuman && msg.sender_role_title
                        ? ` · ${msg.sender_role_title}`
                        : ""}
                    </span>
                    {roleTag && (
                      <span
                        aria-hidden="true"
                        className={`${styles.aiRoleTag} ${roleTag.cls}`}
                      >
                        {roleTag.label}
                      </span>
                    )}
                    {isQaQuestion && (
                      <span className={styles.msgSlotTagQa}>提问</span>
                    )}
                    {isReviseMsg && (
                      <span className={styles.msgSlotTagRevise}>修改意见</span>
                    )}
                    {isQaAnswer && (
                      <span className={styles.msgSlotTagQa}>
                        只读答疑 · 未改报告
                      </span>
                    )}
                    <span className={styles.msgTime}>{msg.time_label}</span>
                  </div>

                  <div
                    className={`${styles.bubble} ${
                      isErrorMsg
                        ? styles.bubbleHalt
                        : isHuman
                        ? isMe
                          ? styles.bubbleHuman
                          : styles.bubbleColleague
                        : styles.bubbleMarkdown
                    }`}
                  >
                    {isErrorMsg ? (
                      renderModelConfigText(msg.text)
                    ) : isHuman ? (
                      msg.text
                    ) : isExecutorHandoff ? (
                      <ExecutorHandoffCard
                        text={msg.text}
                        stage={live ? stage : undefined}
                        curVer={handoff ?? null}
                        streamingDraft={live ? streamingDraft : ""}
                        rightCollapsed={rightCollapsed}
                        groupCitations={groupCitations}
                        onOpenCiteDrawer={onOpenCiteDrawer}
                        onFocusDeliverable={
                          onFocusDeliverable &&
                          (() => onFocusDeliverable(handoff?.version))
                        }
                        onOpenTaskFile={
                          handoff &&
                          handoff.version === activeGroup?.current_version &&
                          !isWorking
                            ? onOpenTaskFile
                            : undefined
                        }
                      />
                    ) : (
                      <>
                        <DeliverableMarkdown
                          contentMd={msg.text}
                          groupCitations={groupCitations}
                          onOpenCiteDrawer={onOpenCiteDrawer}
                          onOpenFile={onOpenTaskFile}
                        />
                        {isQaAnswer &&
                          canToggleQaMode &&
                          !isWorking &&
                          !isQaBusy && (
                            <div className={styles.qaActionBar}>
                              {onAdoptQaAsRevision && (
                                <button
                                  type="button"
                                  className={styles.qaAdoptBtn}
                                  disabled={sendingMsg}
                                  onClick={() => onAdoptQaAsRevision(msg.text)}
                                >
                                  <Sparkles size={12} />
                                  <span>按此修改报告</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className={styles.miniBtn}
                                onClick={() => {
                                  onChangeComposerMode?.("ask");
                                  onFocusComposer();
                                }}
                              >
                                继续追问
                              </button>
                            </div>
                          )}
                      </>
                    )}
                  </div>

                  {isNeedInfoPrompt && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        marginTop: 2,
                      }}
                    >
                      {NEED_INFO_QUICK_ANSWERS.map((ans) => (
                        <button
                          key={ans}
                          type="button"
                          className={styles.miniBtn}
                          onClick={() => onUpdateComposerText(ans)}
                        >
                          一键填入：{ans}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {qaStreaming && (
            <div
              className={`${styles.msgItem} ${styles.msgHangRow} ${styles.msgEnter}`}
            >
              <div className={styles.msgAvatarCol}>
                <AiRoleAvatar
                  agentId={qaStreaming.agentId}
                  senderName={qaStreaming.roleName}
                />
              </div>
              <div className={styles.msgBodyCol}>
                <div className={styles.msgMeta}>
                  <span className={styles.msgSender}>
                    {qaStreaming.roleName}
                  </span>
                  <span className={styles.msgSlotTagQa}>只读答疑中…</span>
                </div>
                <div className={`${styles.bubble} ${styles.bubbleMarkdown}`}>
                  {qaStreaming.progress && (
                    <div className={styles.qaProgressLine}>
                      {qaStreaming.progress}
                    </div>
                  )}
                  {qaStreaming.text ? (
                    <DeliverableMarkdown
                      contentMd={qaStreaming.text}
                      groupCitations={groupCitations}
                      onOpenCiteDrawer={onOpenCiteDrawer}
                      onOpenFile={onOpenTaskFile}
                    />
                  ) : (
                    <span style={{ color: "var(--text-muted)", fontSize: 13 }}>
                      正在结合当前报告核对并组织回答…
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          <TaskTimelineStatusCards
            activeGroup={activeGroup}
            stage={stage}
            currentUserId={currentUserId}
            curVer={curVer}
            rightCollapsed={rightCollapsed}
            canManage={canManage}
            canManageLlm={canManageLlm}
            canSaveAsRule={canSaveAsRule}
            taskPendingReqs={taskPendingReqs}
            onResolveConflict={onResolveConflict}
            onReplyHumanRequest={onReplyHumanRequest}
            onOpenLlmConfig={onOpenLlmConfig}
            onRetryTask={onRetryTask}
          />
        </>
      )}
    </div>
  );
}
