import { Button, Input, Select, Space, Tag } from "antd";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  aiTeamApi,
  type AiTeamMyAiThread,
  type AiTeamRequirement,
  type WorkspaceBot,
} from "../../../api/modules/octopBot";
import type { EmbeddedMessageSlotMeta } from "../../Chat/ChatRouteContext";
import { detectConstraintHint } from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";
import styles from "../AiTeamWorkspace.module.less";

export interface ReqModalTargetPayload {
  mode: "confirm" | "edit";
  thread_id: string;
  msg_pk: number;
  project_id: string;
  req_id?: string;
  title: string;
  statement: string;
}

export interface MyAiUnifiedViewProps {
  standalone: boolean;
  activeTeamId: string | null;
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
  nativeThreadProjectId: string;
  nativeThreadPublic: boolean;
  onChangeNativeProjectId: (val: string) => void;
  onToggleNativeVisibility: (isPublic: boolean) => void;
  onSelectThreadId: (tid: string) => void;
  onOpenCreateFreeGroup: () => void;
  onOpenReqModal: (target: ReqModalTargetPayload) => void;
  onReloadBundle: () => Promise<unknown>;
  toast: ToastFn;
}

export function MyAiUnifiedView({
  standalone,
  activeTeamId,
  currentUserName,
  selectedBot,
  selectedThreadId,
  nativeBotDirectory,
  renderNativeBotChat,
  threads,
  activeThread,
  requirements,
  nativeThreadProjectId,
  nativeThreadPublic,
  onChangeNativeProjectId,
  onToggleNativeVisibility,
  onSelectThreadId,
  onOpenCreateFreeGroup,
  onOpenReqModal,
  onReloadBundle,
  toast,
}: MyAiUnifiedViewProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const hasNativeChat = Boolean(renderNativeBotChat && nativeBotDirectory);

  const sendThreadMessage = () => {
    if (!activeThread || !draft.trim() || sending) return;
    setSending(true);
    void aiTeamApi
      .postMyAiMessage(activeThread.thread_id, draft.trim())
      .then((res) => {
        if (res.llm_error) {
          toast(`模型调用失败已降级：${res.llm_error}`, "warn");
        }
        setDraft("");
        return onReloadBundle();
      })
      .catch((err) => {
        toast(err instanceof Error ? err.message : "发送失败", "error");
      })
      .finally(() => setSending(false));
  };

  return (
    <section className={`${styles.widePane} ${styles.viewEnter}`}>
      <div className={styles.colHeader}>
        <div className={styles.colTitleGroup}>
          <div className={styles.colTitle}>我的 AI · 专属助手与工作空间</div>
          <div className={styles.colSub}>
            默认私密对话（保护日常思考），可按项目一键设为团队公开，并将关键约束升格为可溯源项目要求
          </div>
        </div>
        {standalone && (
          <Button
            size="small"
            icon={<Plus size={14} />}
            onClick={onOpenCreateFreeGroup}
          >
            新建自由多 Bot 群
          </Button>
        )}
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
              <Button
                type="primary"
                size="small"
                icon={<Plus size={14} />}
                data-tour-target="myai-new-thread-btn"
                onClick={() =>
                  void aiTeamApi
                    .createMyAiThread({
                      title: "新需求梳理",
                      project_id: "default",
                      visibility: "private",
                      team_id: activeTeamId,
                    })
                    .then((th) => {
                      onSelectThreadId(th.thread_id);
                      toast("已新建私密工作会话", "success");
                      return onReloadBundle();
                    })
                }
              >
                新建工作会话
              </Button>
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
                    <span style={{ fontSize: 12 }}>
                      {th.visibility === "public" ? "🌐" : "🔒"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className={styles.myAiRight}>
          {!hasNativeChat && (
            <div className={styles.myAiMobileSwitcher}>
              <Select
                size="small"
                style={{ flex: 1, minWidth: 0 }}
                value={activeThread?.thread_id}
                placeholder="选择工作会话"
                onChange={(tid) => onSelectThreadId(tid)}
                options={threads.map((th) => ({
                  value: th.thread_id,
                  label: `${th.visibility === "public" ? "🌐" : "🔒"} ${th.title}`,
                }))}
              />
              <Button
                type="primary"
                size="small"
                icon={<Plus size={13} />}
                onClick={() =>
                  void aiTeamApi
                    .createMyAiThread({
                      title: "新需求梳理",
                      project_id: "default",
                      visibility: "private",
                      team_id: activeTeamId,
                    })
                    .then((th) => {
                      onSelectThreadId(th.thread_id);
                      toast("已新建私密工作会话", "success");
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
                <Space size={6} style={{ marginRight: 6 }}>
                  <Input
                    size="small"
                    style={{ width: 112 }}
                    prefix="项目"
                    value={nativeThreadProjectId}
                    onChange={(e) => onChangeNativeProjectId(e.target.value)}
                  />
                  <Button
                    size="small"
                    onClick={() =>
                      onToggleNativeVisibility(!nativeThreadPublic)
                    }
                  >
                    {nativeThreadPublic ? "🌐 团队公开只读" : "🔒 仅自己可见"}
                  </Button>
                </Space>
              ),
              renderMessageBadge: (msg) =>
                msg.role === "assistant" ? (
                  <div style={{ padding: "0 16px 2px" }}>
                    <Tag color="default" style={{ fontSize: 11.5 }}>
                      AI 建议 · 非约束
                    </Tag>
                  </div>
                ) : null,
              renderMessageFooter: (msg) => {
                if (msg.role !== "user" || !msg.msgPk || !selectedThreadId) {
                  return null;
                }
                const req = requirements.find(
                  (r) => r.source_msg_pk === msg.msgPk,
                );
                const hasHint = !req && detectConstraintHint(msg.content);
                return (
                  <div
                    style={{
                      padding: "2px 16px 6px",
                      display: "flex",
                      justifyContent: "flex-end",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    {req && (
                      <Tag color={req.status === "revoked" ? "red" : "green"}>
                        已确认项目要求 {req.req_id} v{req.version}
                      </Tag>
                    )}
                    {hasHint && (
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                        ✦ 识别到潜在约束
                      </Tag>
                    )}
                    <Button
                      size="small"
                      type="link"
                      data-tour-target="confirm-req-btn"
                      onClick={() =>
                        onOpenReqModal({
                          mode: req ? "edit" : "confirm",
                          thread_id: selectedThreadId,
                          msg_pk: msg.msgPk!,
                          project_id: nativeThreadProjectId || "default",
                          req_id: req?.req_id,
                          title:
                            req?.title || msg.content.slice(0, 28) || "项目要求",
                          statement: req?.statement || msg.content,
                        })
                      }
                    >
                      {req
                        ? "修订 / 撤回要求"
                        : hasHint
                        ? "✓ 一键确认为项目要求"
                        : "✓ 确认为项目要求"}
                    </Button>
                  </div>
                );
              },
            })
          ) : activeThread ? (
            <>
              <div className={styles.colHeader}>
                <div className={styles.colTitleGroup}>
                  <div className={styles.colTitle}>{activeThread.title}</div>
                  <div className={styles.colSub}>
                    项目：{activeThread.project_id} ·{" "}
                    {activeThread.visibility === "public"
                      ? "🌐 团队公开只读（同团队任务 AI 可溯源引用）"
                      : "🔒 仅自己可见（私密隔离）"}
                  </div>
                </div>
                <Button
                  size="small"
                  onClick={() =>
                    void aiTeamApi
                      .patchThreadVisibility(activeThread.thread_id, {
                        visibility:
                          activeThread.visibility === "public"
                            ? "private"
                            : "public",
                        project_id: activeThread.project_id,
                        team_id: activeTeamId,
                      })
                      .then(() => {
                        toast("会话可见性已更新", "success");
                        return onReloadBundle();
                      })
                  }
                >
                  {activeThread.visibility === "public"
                    ? "切换为 🔒 仅自己可见"
                    : "切换为 🌐 团队公开只读"}
                </Button>
              </div>
              <div className={styles.feed}>
                {activeThread.messages.map((m) => {
                  const hasHint =
                    m.role === "user" &&
                    !m.requirement_id &&
                    detectConstraintHint(m.text);
                  return (
                    <div key={m.msg_pk} className={`${styles.msgItem} ${styles.msgEnter}`}>
                      <div className={styles.msgMeta}>
                        <span className={styles.msgSender}>
                          {m.role === "user" ? currentUserName : "专属助手"}
                        </span>
                        {m.is_ai_suggestion && <Tag>AI 建议 · 非约束</Tag>}
                        {m.requirement_id && (
                          <Tag
                            color={
                              m.requirement_status === "revoked"
                                ? "red"
                                : "green"
                            }
                          >
                            已确认项目要求 {m.requirement_id} v
                            {m.requirement_version || 1}
                          </Tag>
                        )}
                        {hasHint && <Tag color="blue">✦ 识别到潜在约束</Tag>}
                        <span className={styles.msgTime}>
                          {m.citation_code} · {m.time_label}
                        </span>
                      </div>
                      <div
                        className={`${styles.bubble} ${
                          m.role === "user" ? styles.bubbleHuman : ""
                        }`}
                      >
                        {m.text}
                      </div>
                      {m.role === "user" && (
                        <div>
                          <Button
                            size="small"
                            data-tour-target="confirm-req-btn"
                            onClick={() =>
                              onOpenReqModal({
                                mode: m.requirement_id ? "edit" : "confirm",
                                thread_id: activeThread.thread_id,
                                msg_pk: m.msg_pk,
                                project_id: activeThread.project_id,
                                req_id: m.requirement_id || undefined,
                                title: m.text.slice(0, 28),
                                statement: m.text,
                              })
                            }
                          >
                            {m.requirement_id
                              ? "修订 / 撤回要求"
                              : hasHint
                              ? "✓ 一键确认为项目要求"
                              : "✓ 确认为项目要求"}
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className={styles.composer}>
                <div className={styles.composerInputRow}>
                  <textarea
                    className={styles.composerTextarea}
                    placeholder="记录需求背景、与专属助手梳理方案..."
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
                    {sending ? "回复中..." : "发送"}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div style={{ padding: 24 }}>
              <div className={styles.emptyBox}>
                请从左侧选择一个 Bot 或新建工作会话开始对话。
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
