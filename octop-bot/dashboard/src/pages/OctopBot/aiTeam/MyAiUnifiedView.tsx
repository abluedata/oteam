import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Dropdown, Select } from "antd";
import type { MenuProps } from "antd";
import {
  Check,
  CheckSquare,
  Layers,
  ListChecks,
  Plus,
  Shield,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  aiTeamApi,
  type AiTeamMyAiThread,
  type AiTeamRequirement,
  type WorkspaceBot,
} from "../../../api/modules/octopBot";
import { isChatStreamError } from "../../../utils/chatStreamError";
import type { EmbeddedMessageSlotMeta } from "../../Chat/ChatRouteContext";
import { publicUrl } from "../../../utils/publicUrl";
import type { ToastFn } from "../TeamAndRoleModals";
import { HumanAvatar } from "./TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";

interface SelectedCaptureItem {
  key: string;
  label: string;
  text: string;
  threadId?: string;
  msgPk?: number;
}

interface FloatingSelectionState {
  text: string;
  top: number;
  left: number;
  placeBelow: boolean;
}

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
    subHeaderBanner?: React.ReactNode;
    renderMessageBadge: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
    renderMessageActions?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
    renderMessageFooter: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
    onOpenNewTask?: () => void;
  }) => React.ReactNode;
  threads: AiTeamMyAiThread[];
  activeThread: AiTeamMyAiThread | null;
  requirements: AiTeamRequirement[];
  onSelectThreadId: (tid: string) => void;
  onOpenCreateFreeGroup: () => void;
  onPromoteRule?: (payload: {
    statement: string;
    thread_id?: string;
    msg_pk?: number;
  }) => Promise<void>;
  onOpenNewTask?: () => void;
  onTurnIntoTask?: (promptText: string) => void;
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
  onOpenNewTask,
  onTurnIntoTask,
  onReloadBundle,
  toast,
}: MyAiUnifiedViewProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [promotingKey, setPromotingKey] = useState<string | null>(null);
  const [localSavedKeys, setLocalSavedKeys] = useState<Set<string>>(new Set());
  const [selectedItems, setSelectedItems] = useState<SelectedCaptureItem[]>([]);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectionPopover, setSelectionPopover] =
    useState<FloatingSelectionState | null>(null);
  const rightPaneRef = useRef<HTMLDivElement | null>(null);

  const hasNativeChat = Boolean(renderNativeBotChat && nativeBotDirectory);
  const canCaptureToTeam = Boolean(onPromoteRule || onTurnIntoTask);
  const isSelecting = multiSelectMode || selectedItems.length > 0;

  // Reset transient selection state when switching bots or threads
  useEffect(() => {
    setSelectedItems([]);
    setMultiSelectMode(false);
    setSelectionPopover(null);
  }, [selectedBot?.agent_id, selectedThreadId, activeThread?.thread_id]);

  // Dismiss popover / selection basket via Escape or clicking outside
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (selectionPopover) {
        setSelectionPopover(null);
      } else if (isSelecting && !document.querySelector('[role="dialog"]')) {
        setSelectedItems([]);
        setMultiSelectMode(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-smart-capture-popover]")) {
        setSelectionPopover(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [selectionPopover, isSelecting]);

  const clearBrowserSelection = useCallback(() => {
    setSelectionPopover(null);
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  const handleCaptureTextSelection = useCallback(
    (e: React.SyntheticEvent) => {
      if (!canCaptureToTeam) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          "textarea, input, button, [contenteditable='true'], [data-smart-capture-ui]",
        )
      ) {
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionPopover(null);
        return;
      }
      const rawText = sel.toString().trim();
      if (rawText.length < 2) {
        setSelectionPopover(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const host = rightPaneRef.current;
      if (!host || !host.contains(range.commonAncestorContainer)) {
        setSelectionPopover(null);
        return;
      }
      const ancestorEl =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement;
      if (ancestorEl?.closest('[class*="errorMessageBox"]')) {
        setSelectionPopover(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        return;
      }
      const placeBelow = rect.top - hostRect.top < 54;
      const top = placeBelow
        ? Math.min(hostRect.height - 48, rect.bottom - hostRect.top + 8)
        : Math.max(8, rect.top - hostRect.top - 46);
      const halfWidth = 178;
      const left = Math.min(
        Math.max(rect.left - hostRect.left + rect.width / 2, halfWidth),
        Math.max(halfWidth, hostRect.width - halfWidth),
      );
      setSelectionPopover({ text: rawText, top, left, placeBelow });
    },
    [canCaptureToTeam],
  );

  const togglePickItem = useCallback((item: SelectedCaptureItem) => {
    setSelectedItems((prev) => {
      const exists = prev.some((it) => it.key === item.key);
      if (exists) {
        return prev.filter((it) => it.key !== item.key);
      }
      return [...prev, item];
    });
  }, []);

  const addSnippetToBasket = useCallback(
    (snippetText: string) => {
      const clean = snippetText.trim();
      if (!clean) return;
      setMultiSelectMode(true);
      setSelectedItems((prev) => {
        if (prev.some((it) => it.text === clean)) {
          return prev;
        }
        return [
          ...prev,
          {
            key: `snip:${Date.now()}:${prev.length}`,
            label: "划词摘录",
            text: clean,
            threadId: selectedThreadId ?? activeThread?.thread_id,
          },
        ];
      });
      clearBrowserSelection();
    },
    [activeThread?.thread_id, clearBrowserSelection, selectedThreadId],
  );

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
    if (promotingKey || !onPromoteRule) return;
    setPromotingKey(key);
    try {
      await onPromoteRule({ statement, thread_id: threadId, msg_pk: msgPk });
      setLocalSavedKeys((prev) => new Set(prev).add(key));
    } finally {
      setPromotingKey(null);
    }
  };

  const handleBatchPromote = async () => {
    if (!onPromoteRule || selectedItems.length === 0 || promotingKey) return;
    const combinedText =
      selectedItems.length === 1
        ? selectedItems[0].text
        : selectedItems.map((it) => it.text.trim()).join("\n");
    const first = selectedItems[0];
    setPromotingKey("batch");
    try {
      await onPromoteRule({
        statement: combinedText,
        thread_id: first.threadId,
        msg_pk: selectedItems.length === 1 ? first.msgPk : undefined,
      });
      setLocalSavedKeys((prev) => {
        const next = new Set(prev);
        for (const it of selectedItems) next.add(it.key);
        return next;
      });
      setSelectedItems([]);
      setMultiSelectMode(false);
    } finally {
      setPromotingKey(null);
    }
  };

  const handleBatchTurnIntoTask = () => {
    if (!onTurnIntoTask || selectedItems.length === 0) return;
    const combinedPrompt =
      selectedItems.length === 1
        ? selectedItems[0].text
        : selectedItems
            .map((it, idx) => `${idx + 1}. 【${it.label}】${it.text.trim()}`)
            .join("\n\n");
    onTurnIntoTask(combinedPrompt);
    setSelectedItems([]);
    setMultiSelectMode(false);
  };

  const exitMultiSelect = () => {
    setSelectedItems([]);
    setMultiSelectMode(false);
  };

  const selectionBannerNode =
    isSelecting && canCaptureToTeam ? (
      <div
        role="region"
        aria-label="已选取上下文工作台"
        data-smart-capture-ui="true"
        className={styles.smartCaptureTopBar}
      >
        <div className={styles.smartCaptureSummary}>
          <span className={styles.smartCaptureCountOrb}>
            <Layers size={12} />
          </span>
          <strong>
            {selectedItems.length > 0
              ? `已选 ${selectedItems.length} 段内容`
              : "多选模式：请点击消息下方勾选框"}
          </strong>
        </div>

        {selectedItems.length > 0 && (
          <div className={styles.smartCaptureChips}>
            {selectedItems.map((item, idx) => (
              <span key={item.key} className={styles.smartCaptureChip}>
                <span className={styles.smartCaptureChipIndex}>{idx + 1}</span>
                <span className={styles.smartCaptureChipText}>
                  {item.label}：{item.text}
                </span>
                <button
                  type="button"
                  aria-label={`移除第 ${idx + 1} 条选取`}
                  className={styles.smartCaptureChipRemove}
                  onClick={() =>
                    setSelectedItems((prev) =>
                      prev.filter((it) => it.key !== item.key),
                    )
                  }
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className={styles.smartCaptureBtnGroup}>
          <button
            type="button"
            className={styles.smartCaptureClearBtn}
            onClick={exitMultiSelect}
          >
            退出多选
          </button>
          {onPromoteRule && (
            <button
              type="button"
              disabled={Boolean(promotingKey) || selectedItems.length === 0}
              className={styles.smartCaptureSecondaryBtn}
              onClick={() => void handleBatchPromote()}
            >
              <Shield size={13} />
              <span>
                {selectedItems.length > 1 ? "合并记为团队要求" : "记为团队要求"}
              </span>
            </button>
          )}
          {onTurnIntoTask && (
            <button
              type="button"
              disabled={selectedItems.length === 0}
              className={styles.smartCapturePrimaryBtn}
              onClick={handleBatchTurnIntoTask}
            >
              <Sparkles size={13} />
              <span>
                {selectedItems.length > 1
                  ? "合并交给团队做任务"
                  : "交给团队做成任务"}
              </span>
            </button>
          )}
        </div>
      </div>
    ) : null;

  const renderTeamMessageActions = (
    msg: EmbeddedMessageSlotMeta,
    opts?: { keyPrefix?: string; threadId?: string; alwaysVisible?: boolean },
  ) => {
    const cleanText = msg.content.trim();
    if (!cleanText || msg.isError || isChatStreamError(cleanText)) {
      return null;
    }
    const prefix = opts?.keyPrefix ?? "native";
    const key = `${prefix}:${msg.msgPk ?? cleanText.slice(0, 24)}`;
    const req = msg.msgPk
      ? requirements.find(
          (r) => r.source_msg_pk === msg.msgPk && r.status === "active",
        )
      : requirements.find(
          (r) => r.statement.trim() === cleanText && r.status === "active",
        );
    const isSaved = Boolean(req) || localSavedKeys.has(key);
    const isPicked = selectedItems.some((it) => it.key === key);
    if (!isSaved && !onPromoteRule && !onTurnIntoTask) {
      return null;
    }
    const isUser = msg.role === "user";
    const speakerLabel = isUser
      ? currentUserName
      : selectedBot?.name || "专属助手";
    const targetThreadId = opts?.threadId ?? selectedThreadId;

    // 1. Multi-select mode: ONLY show a clean checkbox per message (zero repeated action labels!)
    if (isSelecting) {
      return (
        <div
          data-smart-capture-ui="true"
          className={`${styles.msgTeamActionBar} ${styles.msgTeamActionBarVisible}`}
        >
          <button
            type="button"
            aria-pressed={isPicked}
            aria-label={isPicked ? "取消勾选此条消息" : "勾选此条消息"}
            className={`${styles.msgCaptureIconBtn} ${
              isPicked ? styles.msgCaptureIconBtnPicked : ""
            }`}
            onClick={() =>
              togglePickItem({
                key,
                label: speakerLabel,
                text: cleanText,
                threadId: targetThreadId,
                msgPk: msg.msgPk,
              })
            }
          >
            {isPicked ? <CheckSquare size={13} /> : <Square size={13} />}
            {isPicked && <span className={styles.msgPickedTag}>已选</span>}
          </button>
        </div>
      );
    }

    // 2. Normal mode: ONLY a single 24x24 icon button (matching copy/retry/fork) + Dropdown menu
    const menuItems: MenuProps["items"] = [];
    if (onTurnIntoTask) {
      menuItems.push({
        key: "task",
        icon: <Sparkles size={14} />,
        label: "交给团队做成任务",
        onClick: () => onTurnIntoTask(cleanText),
      });
    }
    if (onPromoteRule && !isSaved) {
      menuItems.push({
        key: "rule",
        icon: <Shield size={14} />,
        label: "记为团队要求",
        disabled: promotingKey === key,
        onClick: () =>
          void handlePromote(key, cleanText, targetThreadId, msg.msgPk),
      });
    }
    if (canCaptureToTeam) {
      if (menuItems.length > 0) {
        menuItems.push({ type: "divider" });
      }
      menuItems.push({
        key: "multiselect",
        icon: <ListChecks size={14} />,
        label: "多选组合上下文…",
        onClick: () => {
          setMultiSelectMode(true);
          togglePickItem({
            key,
            label: speakerLabel,
            text: cleanText,
            threadId: targetThreadId,
            msgPk: msg.msgPk,
          });
        },
      });
    }

    const revealImmediately =
      Boolean(opts?.alwaysVisible) ||
      isSaved ||
      Boolean(msg.isLatestAssistant);

    return (
      <div
        data-smart-capture-ui="true"
        className={[
          styles.msgTeamActionBar,
          isUser ? styles.msgTeamActionBarUser : "",
          revealImmediately ? styles.msgTeamActionBarVisible : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {isSaved && (
          <span className={styles.msgSavedMicroBadge}>
            <Check size={11} />
            <span>已记为团队要求</span>
          </span>
        )}
        {menuItems.length > 0 && (
          <Dropdown
            trigger={["click"]}
            placement={isUser ? "bottomRight" : "bottomLeft"}
            menu={{ items: menuItems }}
          >
            <button
              type="button"
              data-tour-target="myai-promote-btn"
              aria-label="流转到团队"
              title="流转到团队（转为任务 / 记为要求 / 多选组合）"
              className={styles.msgCaptureIconBtn}
            >
              <Sparkles size={13} />
            </button>
          </Dropdown>
        )}
      </div>
    );
  };

  return (
    <section className={`${styles.widePane} ${styles.viewEnter}`}>
      {standalone && (
        <div className={`${styles.colHeader} ${styles.detailHeader}`}>
          <div className={styles.colSub} style={{ marginTop: 0 }}>
            默认仅自己可见 · 聊出结论后可一键记为团队要求，或直接交给团队做成任务
          </div>
          <Button
            size="small"
            icon={<Plus size={14} />}
            onClick={onOpenCreateFreeGroup}
          >
            新建自由群
          </Button>
        </div>
      )}

      <div className={styles.myAiSplit}>
        <div className={styles.myAiLeft}>
          {hasNativeChat ? (
            <div className={styles.myAiNativeDirWrap}>{nativeBotDirectory}</div>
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

        <div
          ref={rightPaneRef}
          className={styles.myAiRight}
          data-tour-target="myai-area"
          data-selection-mode={isSelecting ? "true" : undefined}
          onMouseUp={handleCaptureTextSelection}
          onKeyUp={handleCaptureTextSelection}
          onScrollCapture={() => {
            if (selectionPopover) setSelectionPopover(null);
          }}
        >
          {selectionPopover && canCaptureToTeam && (
            <div
              role="toolbar"
              aria-label="划词快捷采纳"
              data-smart-capture-ui="true"
              data-smart-capture-popover="true"
              className={styles.selectionFloatingBar}
              style={{
                top: selectionPopover.top,
                left: selectionPopover.left,
              }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <span className={styles.selectionCharBadge}>
                <Sparkles size={11} />
                <span>已选 {selectionPopover.text.length} 字</span>
              </span>
              <span className={styles.selectionBarDivider} aria-hidden="true" />
              <button
                type="button"
                className={styles.selectionBarBtn}
                onClick={() => addSnippetToBasket(selectionPopover.text)}
              >
                <Plus size={12} />
                <span>加入选取</span>
              </button>
              {onPromoteRule && (
                <button
                  type="button"
                  disabled={Boolean(promotingKey)}
                  className={styles.selectionBarBtn}
                  onClick={() => {
                    const text = selectionPopover.text;
                    clearBrowserSelection();
                    void handlePromote(
                      `snip:${text.slice(0, 24)}`,
                      text,
                      selectedThreadId ?? activeThread?.thread_id,
                    );
                  }}
                >
                  <Shield size={12} />
                  <span>记为团队要求</span>
                </button>
              )}
              {onTurnIntoTask && (
                <button
                  type="button"
                  className={`${styles.selectionBarBtn} ${styles.selectionBarBtnPrimary}`}
                  onClick={() => {
                    const text = selectionPopover.text;
                    clearBrowserSelection();
                    onTurnIntoTask(text);
                  }}
                >
                  <Sparkles size={12} />
                  <span>交给团队做成任务</span>
                </button>
              )}
            </div>
          )}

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
            <>
              {/* Fallback top banner if custom renderNativeBotChat does not mount subHeaderBanner */}
              {renderNativeBotChat({
                onOpenNewTask,
                extraHeaderControls: (
                  <>
                    {canCaptureToTeam && !isSelecting && (
                      <button
                        type="button"
                        className={styles.headerMultiSelectBtn}
                        onClick={() => setMultiSelectMode(true)}
                        title="勾选多条对话合并生成团队任务或团队要求"
                      >
                        <ListChecks size={13} />
                        <span>多选流转</span>
                      </button>
                    )}
                    <span
                      className={`${styles.statusPill} ${styles.pillBlue}`}
                      style={{ marginRight: 6 }}
                      title="点击消息旁星标图标、直接划词、或开启多选流转，即可提炼给团队"
                    >
                      默认仅自己可见
                    </span>
                  </>
                ),
                subHeaderBanner: selectionBannerNode,
                renderMessageBadge: () => null,
                renderMessageActions: (msg) =>
                  renderTeamMessageActions(msg, {
                    keyPrefix: "native",
                    threadId: selectedThreadId,
                  }),
                renderMessageFooter: (msg) =>
                  renderTeamMessageActions(msg, {
                    keyPrefix: "native",
                    threadId: selectedThreadId,
                    alwaysVisible: true,
                  }),
              })}
            </>
          ) : activeThread ? (
            <>
              <div className={`${styles.colHeader} ${styles.detailHeader}`}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <HumanAvatar
                    userId={currentUserId}
                    name={currentUserName}
                    size="md"
                  />
                  <div>
                    <div style={{ fontSize: 14.5, fontWeight: 700 }}>
                      {activeThread.title}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      默认仅自己可见 · 聊出结论后可一键记为团队要求或发起任务
                    </div>
                  </div>
                </div>
                {(() => {
                  const lastMsg =
                    activeThread.messages[activeThread.messages.length - 1];
                  if (!lastMsg || !lastMsg.text.trim() || isSelecting) {
                    return null;
                  }
                  const lastKey = `th:${lastMsg.msg_pk}`;
                  const matchedReq = requirements.find(
                    (r) =>
                      (lastMsg.requirement_id &&
                        r.req_id === lastMsg.requirement_id) ||
                      (r.source_msg_pk === lastMsg.msg_pk &&
                        r.status === "active"),
                  );
                  const isLastSaved =
                    Boolean(lastMsg.requirement_id || matchedReq) ||
                    localSavedKeys.has(lastKey);
                  return (
                    <div className={styles.smartCaptureBtnGroup}>
                      {isLastSaved ? (
                        <span className={styles.msgSavedMicroBadge}>
                          <Check size={12} />
                          <span>已记为团队要求</span>
                        </span>
                      ) : onPromoteRule ? (
                        <button
                          type="button"
                          data-tour-target="myai-promote-btn"
                          disabled={promotingKey === lastKey}
                          className={styles.smartCaptureSecondaryBtn}
                          onClick={() =>
                            void handlePromote(
                              lastKey,
                              lastMsg.text,
                              activeThread.thread_id,
                              lastMsg.msg_pk,
                            )
                          }
                        >
                          <Shield size={13} />
                          <span>记为团队要求</span>
                        </button>
                      ) : null}
                      {onTurnIntoTask && (
                        <button
                          type="button"
                          className={styles.smartCapturePrimaryBtn}
                          onClick={() => onTurnIntoTask(lastMsg.text)}
                        >
                          <Sparkles size={13} />
                          <span>交给团队做成任务</span>
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>
              {selectionBannerNode}

              <div className={styles.feed}>
                {activeThread.messages.map((m) => {
                  const isMe = m.role === "user";
                  const key = `th:${m.msg_pk}`;
                  const isPicked = selectedItems.some((it) => it.key === key);

                  return (
                    <div
                      key={m.msg_pk}
                      className={`${styles.msgItem} ${styles.msgHangRow} ${
                        styles.msgEnter
                      } ${isPicked ? styles.msgHangRowPicked : ""}`}
                    >
                      <div className={styles.msgAvatarCol}>
                        {isMe ? (
                          <HumanAvatar
                            userId={currentUserId}
                            name={currentUserName}
                            size="md"
                          />
                        ) : (
                          <img
                            src={publicUrl(
                              "assets/svg/avatar-ai-assistant.svg",
                            )}
                            alt=""
                            className={styles.aiRoleAvatar}
                          />
                        )}
                      </div>
                      <div className={styles.msgBodyCol}>
                        <div className={styles.msgMeta}>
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
                        {isSelecting &&
                          renderTeamMessageActions(
                            {
                              id: String(m.msg_pk),
                              role: m.role,
                              content: m.text,
                              msgPk: m.msg_pk,
                            },
                            {
                              keyPrefix: "th",
                              threadId: activeThread.thread_id,
                              alwaysVisible: true,
                            },
                          )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className={styles.composer}>
                <div className={styles.composerPod}>
                  <div className={styles.composerInputRow}>
                    <textarea
                      data-tour-target="myai-composer"
                      rows={1}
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
                      className={`${styles.btnPrimary} ${styles.composerSendBtn}`}
                      disabled={sending || !draft.trim()}
                      onClick={sendThreadMessage}
                    >
                      {sending ? "回复中…" : "发送"}
                    </button>
                  </div>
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
