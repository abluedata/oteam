import { useState } from "react";
import { Button, Select } from "antd";
import { Check, Plus, Shield } from "lucide-react";
import {
  aiTeamApi,
  type AiTeamMyAiThread,
  type AiTeamRequirement,
  type WorkspaceBot,
} from "../../../api/modules/octopBot";
import type { EmbeddedMessageSlotMeta } from "../../Chat/ChatRouteContext";
import type { ToastFn } from "../TeamAndRoleModals";
import { HumanAvatar } from "./TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";

export interface ReqModalTargetPayload {
  mode: "confirm" | "edit";
  thread_id?: string;
  msg_pk?: number;
  project_id: string;
  req_id?: string;
  title: string;
  statement: string;
}

export interface MyAiUnifiedViewProps {
  standalone: boolean;
  activeTeamId: string | null;
  currentUserId?: number;
  currentUserName: string;
  selectedBot?: WorkspaceBot | null;
  selectedThreadId?: string;
  nativeBotDirectory?: React.ReactNode;
  renderNativeBotChat?: (slots: {
    extraHeaderControls: React.ReactNode;
    renderMessageBadge: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
    renderMessageFooter: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  }) => React.ReactNode;
  threads: AiTeamMyAiThread[];
  activeThread: AiTeamMyAiThread | null;
  requirements: AiTeamRequirement[];
  onSelectThreadId: (tid: string) => void;
  onOpenCreateFreeGroup: () => void;
  onPromoteRule: (payload: {
    statement: string;
    thread_id?: string;
    msg_pk?: number;
  }) => Promise<void>;
  onTurnIntoTask: (promptText: string) => void;
  onReloadBundle: () => Promise<unknown>;
  toast: ToastFn;
}

export function MyAiUnifiedView({
  standalone,
  activeTeamId,
  currentUserId,
  currentUserName,
  selectedBot,
  selectedThreadId,
  nativeBotDirectory,
  renderNativeBotChat,
  threads,
  activeThread,
  requirements,
  onSelectThreadId,
  onOpenCreateFreeGroup,
  onPromoteRule,
  onTurnIntoTask,
  onReloadBundle,
  toast,
}: MyAiUnifiedViewProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);
  const [localSavedKeys, setLocalSavedKeys] = useState<Set<string>>(new Set());

  const hasNativeChat = Boolean(renderNativeBotChat && nativeBotDirectory);

  const sendThreadMessage = () => {
    if (!activeThread || !draft.trim() || sending) return;
    setSending(true);
    void aiTeamApi
      .postMyAiMessage(activeThread.thread_id, draft.trim())
      .then((res) => {
        if (res.llm_error) {
          toast(res.llm_error, "error");
        }
        setDraft("");
        return onReloadBundle();
      })
      .catch((err) => {
        toast(err instanceof Error ? err.message : "发送失败", "error");
      })
      .finally(() => setSending(false));
  };

  const handlePromote = async (
    key: string,
    statement: string,
    threadId?: string,
    msgPk?: number,
  ) => {
    if (promotingKey) return;
    setPromotingKey(key);
    try {
      await onPromoteRule({ statement, thread_id: threadId, msg_pk: msgPk });
      setLocalSavedKeys((prev) => new Set(prev).add(key));
    } finally {
      setPromotingKey(null);
    }
  };

  return (
    <section className={`${styles.widePane} ${styles.viewEnter}`}>
      <div className={styles.colHeader}>
        <div className={styles.colTitleGroup}>
          <div className={styles.colTitle}>我的 AI · 私密思考工作区</div>
          <div className={styles.colSub}>
            默认仅自己可见 ·
            聊出结论后可一键记为团队要求，或直接交给团队做成任务
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className={`${styles.statusPill} ${styles.pillBlue}`}>
            私密思考区
          </span>
          {standalone && (
            <Button
              size="small"
              icon={<Plus size={14} />}
              onClick={onOpenCreateFreeGroup}
            >
              新建自由群
            </Button>
          )}
        </div>
      </div>

      <div className={styles.myAiSplit}>
        <div className={styles.myAiLeft}>
          {hasNativeChat ? (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
              }}
            >
              {nativeBotDirectory}
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "2px 4px 4px",
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  {currentUserName}的私密会话
                </strong>
                <button
                  type="button"
                  data-tour-target="myai-new-thread-btn"
                  className={styles.iconChipBtn}
                  onClick={() =>
                    void aiTeamApi
                      .createMyAiThread({
                        title: `新思考会话 ${threads.length + 1}`,
                        project_id: "default",
                        visibility: "private",
                        team_id: activeTeamId,
                      })
                      .then((th) => {
                        onSelectThreadId(th.thread_id);
                        toast("已新建私密会话", "success");
                        return onReloadBundle();
                      })
                  }
                >
                  <Plus size={13} />
                  <span>新建</span>
                </button>
              </div>
              {threads.map((th) => {
                const active = activeThread?.thread_id === th.thread_id;
                return (
                  <button
                    key={th.thread_id}
                    type="button"
                    className={`${styles.taskRow} ${
                      active ? styles.taskRowActive : ""
                    }`}
                    onClick={() => onSelectThreadId(th.thread_id)}
                  >
                    {active && <span className={styles.activeBar} />}
                    <span className={styles.taskName}>{th.title}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className={styles.myAiRight} data-tour-target="myai-area">
          {!hasNativeChat && (
            <div className={styles.myAiMobileSwitcher}>
              <Select
                size="small"
                style={{ flex: 1, minWidth: 0 }}
                value={activeThread?.thread_id}
                placeholder="选择私密会话"
                onChange={(tid) => onSelectThreadId(tid)}
                options={threads.map((th) => ({
                  value: th.thread_id,
                  label: th.title,
                }))}
              />
              <Button
                type="primary"
                size="small"
                icon={<Plus size={13} />}
                onClick={() =>
                  void aiTeamApi
                    .createMyAiThread({
                      title: `新思考会话 ${threads.length + 1}`,
                      project_id: "default",
                      visibility: "private",
                      team_id: activeTeamId,
                    })
                    .then((th) => {
                      onSelectThreadId(th.thread_id);
                      toast("已新建私密会话", "success");
                      return onReloadBundle();
                    })
                }
              >
                新建
              </Button>
            </div>
          )}

          {renderNativeBotChat && selectedBot ? (
            renderNativeBotChat({
              extraHeaderControls: (
                <span
                  className={`${styles.statusPill} ${styles.pillBlue}`}
                  style={{ marginRight: 6 }}
                >
                  默认仅自己可见
                </span>
              ),
              renderMessageBadge: () => null,
              renderMessageFooter: (msg) => {
                if (!msg.content.trim()) {
                  return null;
                }
                const key = `native:${msg.msgPk ?? msg.content.slice(0, 24)}`;
                const req = msg.msgPk
                  ? requirements.find((r) => r.source_msg_pk === msg.msgPk)
                  : requirements.find(
                      (r) =>
                        r.statement.trim() === msg.content.trim() &&
                        r.status === "active",
                    );
                const isSaved = Boolean(req) || localSavedKeys.has(key);
                return (
                  <div
                    style={{
                      padding: "4px 16px 6px",
                      display: "flex",
                      justifyContent: "flex-end",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    {isSaved ? (
                      <span
                        className={`${styles.bridgePill} ${styles.bridgePillSaved}`}
                      >
                        <Check size={12} />
                        <span>已记为团队要求</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-tour-target="myai-promote-btn"
                        disabled={promotingKey === key}
                        className={styles.bridgePill}
                        onClick={() =>
                          void handlePromote(
                            key,
                            msg.content,
                            selectedThreadId,
                            msg.msgPk,
                          )
                        }
                      >
                        <Shield size={12} />
                        <span>记为团队要求</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.bridgePill}
                      onClick={() => onTurnIntoTask(msg.content)}
                    >
                      <Plus size={12} />
                      <span>交给团队做成任务</span>
                    </button>
                  </div>
                );
              },
            })
          ) : activeThread ? (
            <>
              <div className={styles.colHeader}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <HumanAvatar
                    userId={currentUserId}
                    name={currentUserName}
                    size="md"
                  />
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>
                      {activeThread.title}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      默认仅自己可见 · 聊出结论后可一键记为团队要求或发起任务
                    </div>
                  </div>
                </div>
              </div>

              <div className={styles.feed}>
                {activeThread.messages.map((m) => {
                  const isMe = m.role === "user";
                  const key = `th:${m.msg_pk}`;
                  const matchedReq = requirements.find(
                    (r) =>
                      (m.requirement_id && r.req_id === m.requirement_id) ||
                      (r.source_msg_pk === m.msg_pk && r.status === "active"),
                  );
                  const isSaved =
                    Boolean(m.requirement_id || matchedReq) ||
                    localSavedKeys.has(key);

                  return (
                    <div
                      key={m.msg_pk}
                      className={`${styles.msgItem} ${styles.msgEnter}`}
                    >
                      <div className={styles.msgMeta}>
                        {isMe ? (
                          <HumanAvatar
                            userId={currentUserId}
                            name={currentUserName}
                          />
                        ) : (
                          <span className={styles.aiBadgeAssistant}>助</span>
                        )}
                        <span className={styles.msgSender}>
                          {isMe ? currentUserName : "专属助手"}
                        </span>
                        <span className={styles.msgTime}>{m.time_label}</span>
                      </div>
                      <div
                        className={`${styles.bubble} ${
                          isMe ? styles.bubbleHuman : ""
                        }`}
                      >
                        {m.text}
                      </div>
                      {m.text.trim() && (
                        <div
                          style={{
                            display: "flex",
                            gap: 8,
                            flexWrap: "wrap",
                            marginTop: 2,
                          }}
                        >
                          {isSaved ? (
                            <span
                              className={`${styles.bridgePill} ${styles.bridgePillSaved}`}
                            >
                              <Check size={12} />
                              <span>已记为团队要求</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              data-tour-target="myai-promote-btn"
                              disabled={promotingKey === key}
                              className={styles.bridgePill}
                              onClick={() =>
                                void handlePromote(
                                  key,
                                  m.text,
                                  activeThread.thread_id,
                                  m.msg_pk,
                                )
                              }
                            >
                              <Shield size={12} />
                              <span>记为团队要求</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className={styles.bridgePill}
                            onClick={() => onTurnIntoTask(m.text)}
                          >
                            <Plus size={12} />
                            <span>交给团队做成任务</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className={styles.composer}>
                <div className={styles.composerInputRow}>
                  <textarea
                    data-tour-target="myai-composer"
                    className={styles.composerTextarea}
                    placeholder="和你的助手理一理想法…"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229
                      ) {
                        e.preventDefault();
                        sendThreadMessage();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    disabled={sending || !draft.trim()}
                    onClick={sendThreadMessage}
                  >
                    {sending ? "回复中…" : "发送"}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div style={{ padding: 24 }}>
              <div className={styles.emptyBox}>
                点击左侧「新建」开始私密梳理，聊出结论后可一键记为团队要求。
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
