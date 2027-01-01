import { useEffect, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  AtSign,
  MessageCircle,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Send,
  Shield,
  X,
} from "lucide-react";
import type {
  AiTeamDeliverableVersion,
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../../api/modules/octopBot";
import {
  parseUploadedTaskFile,
  TASK_FILE_ACCEPT,
  type ToastFn,
} from "../../TeamAndRoleModals";
import {
  deriveComposerCopy,
  type TaskDetailOpenMenu,
} from "./taskDetailHelpers";
import styles from "../../AiTeamWorkspace.module.less";

export interface TaskBottomComposerProps {
  activeGroup: AiTeamTaskSummary | null;
  curVer: AiTeamDeliverableVersion | null;
  currentUserDisplayName: string;
  otherMembers: AiTeamUser[];
  stage: string | undefined;
  isWorking: boolean;
  isQaBusy: boolean;
  isQaMode: boolean;
  canToggleQaMode: boolean;
  composerLocked: boolean;
  rightCollapsed: boolean;
  composerText: string;
  pendingAttach: { name: string; content: string } | null;
  sendingMsg: boolean;
  pausingTask: boolean;
  resumingTask: boolean;
  openMenu: TaskDetailOpenMenu;
  composerInputRef: RefObject<HTMLTextAreaElement>;
  onToggleMenu: (menu: Exclude<TaskDetailOpenMenu, null>) => void;
  onCloseMenu: () => void;
  onChangeComposerMode?: (mode: "ask" | "revise") => void;
  onPauseTask?: () => Promise<void>;
  onResumeTask?: () => Promise<void>;
  onCreateHumanRequest: (
    targetUserId: number,
    question: string,
  ) => Promise<void>;
  onOpenCitePicker: () => void;
  onUpdateComposerText: (next: string) => void;
  onSetPendingAttach: (next: { name: string; content: string } | null) => void;
  onSendMessage: (overrideText?: string) => void;
  toast?: ToastFn;
}

export function TaskBottomComposer({
  activeGroup,
  curVer,
  currentUserDisplayName,
  otherMembers,
  stage,
  isWorking,
  isQaBusy,
  isQaMode,
  canToggleQaMode,
  composerLocked,
  rightCollapsed,
  composerText,
  pendingAttach,
  sendingMsg,
  pausingTask,
  resumingTask,
  openMenu,
  composerInputRef,
  onToggleMenu,
  onCloseMenu,
  onChangeComposerMode,
  onPauseTask,
  onResumeTask,
  onCreateHumanRequest,
  onOpenCitePicker,
  onUpdateComposerText,
  onSetPendingAttach,
  onSendMessage,
  toast,
}: TaskBottomComposerProps) {
  const { t } = useTranslation();
  const [parsingAttach, setParsingAttach] = useState(false);
  const [askTargetId, setAskTargetId] = useState<number>(0);
  const [askQuestion, setAskQuestion] = useState("");

  useEffect(() => {
    if (
      otherMembers.length > 0 &&
      !otherMembers.some((u) => u.id === askTargetId)
    ) {
      setAskTargetId(otherMembers[0].id);
    }
  }, [otherMembers, askTargetId]);

  if (!activeGroup) return null;
  if (activeGroup.sop_summary && (!canToggleQaMode || isWorking)) return null;

  const { placeholder, sendLabel } = deriveComposerCopy({
    stage,
    isWorking,
    rightCollapsed,
    isQaBusy,
    isQaMode,
    canToggleQaMode,
    curVerVersion: curVer ? curVer.version : null,
    sendingMsg,
  });

  return (
    <div
      className={`${styles.composer} ${
        stage === "need_info" ? styles.composerNeedInfo : ""
      }`}
    >
      {stage === "need_info" && (
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: "var(--accent-amber)",
          }}
        >
          直接回答上面的问题，AI 会接着完成初稿
        </div>
      )}

      {stage === "paused" && rightCollapsed && (
        <div className={styles.pausedComposerBar}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              minWidth: 0,
              flex: 1,
            }}
          >
            <Pause
              size={14}
              style={{ color: "var(--accent-amber)", flexShrink: 0 }}
            />
            <span style={{ fontSize: 12.5, color: "var(--text-primary)" }}>
              <strong>任务已暂停</strong>
              <span style={{ color: "var(--text-secondary)" }}>
                {curVer
                  ? ` · 当前第 ${curVer.version} 版，可继续或下方补充意见`
                  : " · 可直接继续或下方补充说明"}
              </span>
            </span>
          </div>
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

      {openMenu === "ask" && otherMembers.length > 0 && (
        <div
          className={styles.popoverMenu}
          style={{
            bottom: "calc(100% + 6px)",
            left: 16,
            right: 16,
            padding: 14,
            gap: 10,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <strong style={{ fontSize: 13 }}>问同事一个需要确认的问题</strong>
            <button
              type="button"
              className={styles.iconChipBtn}
              onClick={onCloseMenu}
            >
              <X size={13} />
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, fontWeight: 600 }}>
              问哪位同事？
            </label>
            <select
              className={styles.textInputInline}
              value={askTargetId}
              onChange={(e) => setAskTargetId(Number(e.target.value))}
            >
              {otherMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.display_name || m.username} · {m.role_title || m.job_title}
                  {m.responsibility ? `（${m.responsibility}）` : ""}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 12, fontWeight: 600 }}>
              具体问题（1 句话）
            </label>
            <input
              type="text"
              className={styles.textInputInline}
              placeholder="例如：高并发兑换超出库存时，前端展示排队还是直接提示抢光？"
              value={askQuestion}
              onChange={(e) => setAskQuestion(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              disabled={!askQuestion.trim()}
              className={`${styles.btnPrimary} ${styles.btnSm}`}
              onClick={() => {
                const q = askQuestion.trim();
                if (!q || !askTargetId) return;
                setAskQuestion("");
                onCloseMenu();
                void onCreateHumanRequest(askTargetId, q);
              }}
            >
              发给同事
            </button>
          </div>
        </div>
      )}

      <div className={styles.composerPod}>
        {stage !== "need_info" && (
          <div className={styles.composerToolbar}>
            <div className={styles.composerLeftBtns}>
              {canToggleQaMode && onChangeComposerMode && (
                <div
                  className={styles.composerModeSwitch}
                  role="group"
                  aria-label="发送模式"
                >
                  <button
                    type="button"
                    disabled={composerLocked}
                    aria-pressed={isQaMode}
                    className={`${styles.composerModeBtn} ${
                      isQaMode ? styles.composerModeBtnActive : ""
                    }`}
                    onClick={() => onChangeComposerMode("ask")}
                  >
                    <MessageCircle size={12} />
                    <span>向 AI 提问</span>
                  </button>
                  <button
                    type="button"
                    data-tour-target="revise-btn"
                    disabled={composerLocked}
                    aria-pressed={!isQaMode}
                    className={`${styles.composerModeBtn} ${
                      !isQaMode ? styles.composerModeBtnActive : ""
                    }`}
                    onClick={() => onChangeComposerMode("revise")}
                  >
                    <Pencil size={12} />
                    <span>提修改意见</span>
                  </button>
                </div>
              )}

              <label
                className={`${styles.miniBtn} ${
                  isWorking || isQaBusy || parsingAttach
                    ? styles.miniBtnDisabled
                    : ""
                }`}
                title={
                  isWorking
                    ? "AI 生成中，如需调整请先暂停任务"
                    : isQaBusy
                    ? "AI 正在回答提问，请稍候"
                    : undefined
                }
              >
                <Paperclip size={13} />
                <span>{parsingAttach ? "正在解析…" : "补充资料"}</span>
                <input
                  type="file"
                  accept={TASK_FILE_ACCEPT}
                  disabled={isWorking || isQaBusy || parsingAttach}
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    setParsingAttach(true);
                    void parseUploadedTaskFile(f, t)
                      .then((doc) => {
                        onSetPendingAttach({
                          name: doc.name,
                          content: doc.content,
                        });
                      })
                      .catch((err) => {
                        toast?.(
                          err instanceof Error
                            ? err.message
                            : `解析「${f.name}」失败`,
                          "error",
                        );
                      })
                      .finally(() => setParsingAttach(false));
                  }}
                />
              </label>

              <button
                type="button"
                disabled={isWorking || isQaBusy}
                title={
                  isWorking
                    ? "AI 生成中，如需调整请先暂停任务"
                    : isQaBusy
                    ? "AI 正在回答提问，请稍候"
                    : undefined
                }
                className={styles.miniBtn}
                onClick={onOpenCitePicker}
              >
                <Shield size={13} />
                <span>引用团队要求</span>
              </button>

              {otherMembers.length > 0 && (
                <button
                  type="button"
                  disabled={isWorking || isQaBusy}
                  title={
                    isWorking
                      ? "AI 生成中，如需调整请先暂停任务"
                      : isQaBusy
                      ? "AI 正在回答提问，请稍候"
                      : undefined
                  }
                  className={styles.miniBtn}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleMenu("ask");
                  }}
                >
                  <AtSign size={13} />
                  <span>找同事确认</span>
                </button>
              )}
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 11.5,
                color: "var(--text-muted)",
              }}
            >
              {canToggleQaMode && !isWorking && (
                <span
                  className={
                    isQaMode
                      ? styles.composerModeHintAsk
                      : styles.composerModeHintRevise
                  }
                >
                  {isQaMode
                    ? "只读答疑 · 不重写报告"
                    : `将生成第 ${(curVer?.version ?? 0) + 1} 版`}
                </span>
              )}
              {pendingAttach && (
                <span className={styles.provChip}>
                  <span>📎 {pendingAttach.name}</span>
                  <button
                    type="button"
                    className={styles.chipCloseBtn}
                    onClick={() => onSetPendingAttach(null)}
                  >
                    <X size={12} />
                  </button>
                </span>
              )}
              <span>以 {currentUserDisplayName} 身份参与</span>
            </div>
          </div>
        )}

        <div className={styles.composerInputRow}>
          <textarea
            ref={composerInputRef}
            className={styles.composerTextarea}
            rows={1}
            disabled={composerLocked}
            placeholder={placeholder}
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
                if (
                  sendingMsg ||
                  composerLocked ||
                  (!composerText.trim() && !pendingAttach)
                ) {
                  return;
                }
                onSendMessage();
              }
            }}
          />
          {isWorking && rightCollapsed && onPauseTask ? (
            <button
              type="button"
              className={`${styles.btnAmber} ${styles.composerSendBtn}`}
              disabled={pausingTask}
              onClick={() => void onPauseTask()}
            >
              <Pause size={13} />
              <span>{pausingTask ? "正在暂停…" : "暂停任务"}</span>
            </button>
          ) : (
            <button
              type="button"
              className={`${styles.btnPrimary} ${styles.composerSendBtn}`}
              disabled={
                sendingMsg ||
                composerLocked ||
                (!composerText.trim() && !pendingAttach)
              }
              onClick={() => onSendMessage()}
            >
              <Send size={13} />
              <span>{sendLabel}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
