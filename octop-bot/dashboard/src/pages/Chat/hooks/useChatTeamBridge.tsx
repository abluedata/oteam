import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { Dropdown } from "antd";
import { useTranslation } from "react-i18next";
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
import { useNavigate } from "react-router-dom";
import { message as antMessage } from "@/utils/antdMessage";
import {
  aiTeamApi,
  type AiTeamRequirement,
} from "../../../api/modules/octopBot";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { isChatStreamError } from "../../../utils/chatStreamError";
import { navAllowed } from "../../../utils/permissions";
import {
  clearTourSpotlights,
  filterTourSteps,
  highlightTourTargets,
  markTourStepDoneInStore,
  readStoredActiveTeamId,
  resolvePreferredTeamId,
  subscribeActiveTeamId,
} from "../../OctopBot/aiTeamUtils";
import { useAiTeamTourState } from "../../OctopBot/useAiTeamTourState";
import { GuidedTourDock } from "../../OctopBot/aiTeam/GuidedTourDock";
import type { ChatTaskPublishOptions } from "./useChatPublishTask";
import type { EmbeddedMessageSlotMeta } from "../ChatRouteContext";
import { accountDisplayName } from "../utils/accountDisplayName";
import styles from "../components/ChatTeamBridge.module.less";

interface SelectedCaptureItem {
  key: string;
  label: string;
  text: string;
  threadId?: string;
  msgPk?: number;
  isUser?: boolean;
}

interface FloatingSelectionState {
  text: string;
  top: number;
  left: number;
  placeBelow: boolean;
}

export function useChatTeamBridge({
  enabled,
  activeAgentId,
  activeAgentName,
  activeThreadId,
  hasMessages = true,
  onFocusComposer,
  onOpenTask,
  taskModalOpen = false,
  hostRef,
}: {
  enabled: boolean;
  activeAgentId?: string | null;
  activeAgentName?: string | null;
  activeThreadId?: string | null;
  hasMessages?: boolean;
  onFocusComposer?: () => void;
  onOpenTask?: (text: string, options: ChatTaskPublishOptions) => void;
  taskModalOpen?: boolean;
  hostRef: RefObject<HTMLDivElement>;
}) {
  const user = useCurrentUser();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const canTeamTasks =
    enabled && !!onOpenTask && Boolean(user && navAllowed(user, "octop-bot"));
  const canTeamRules =
    enabled && Boolean(user && navAllowed(user, "octop-bot-exp"));
  const active = canTeamTasks || canTeamRules;

  const [activeTeamId, setActiveTeamId] = useState<string | null>(() =>
    readStoredActiveTeamId(user?.id ?? null),
  );
  const [teamsCatalog, setTeamsCatalog] = useState<Array<{ team_id: string }>>(
    [],
  );
  const [requirements, setRequirements] = useState<AiTeamRequirement[]>([]);

  const [promotingKey, setPromotingKey] = useState<string | null>(null);
  const [localSavedKeys, setLocalSavedKeys] = useState<Set<string>>(new Set());
  const [selectedItems, setSelectedItems] = useState<SelectedCaptureItem[]>([]);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectionPopover, setSelectionPopover] =
    useState<FloatingSelectionState | null>(null);

  const isSelecting = multiSelectMode || selectedItems.length > 0;
  const currentUserName = useMemo(() => accountDisplayName(user), [user]);

  // Load active team & existing team requirements silently only when team permissions exist
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void aiTeamApi
      .myTeams()
      .then((teams) => {
        if (cancelled) return;
        setTeamsCatalog(teams);
        const tid = resolvePreferredTeamId(user?.id ?? null, teams);
        setActiveTeamId(tid);
        if (canTeamRules) {
          return aiTeamApi.requirements({ team_id: tid }).then((reqs) => {
            if (!cancelled) setRequirements(reqs);
          });
        }
        return undefined;
      })
      .catch(() => {
        // Keep personal chat clean even if team metadata is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [active, canTeamRules, user?.id]);

  // Stay synced when the user switches teams in /octop-bot
  useEffect(() => {
    if (!active) return undefined;
    return subscribeActiveTeamId(user?.id ?? null, (storedTid) => {
      const nextTid = resolvePreferredTeamId(user?.id ?? null, teamsCatalog);
      const resolved =
        storedTid &&
        (teamsCatalog.length === 0 ||
          teamsCatalog.some((t) => t.team_id === storedTid))
          ? storedTid
          : nextTid;
      setActiveTeamId((prev) => {
        if (prev === resolved) return prev;
        if (canTeamRules) {
          void aiTeamApi
            .requirements({ team_id: resolved })
            .then(setRequirements)
            .catch(() => undefined);
        }
        return resolved;
      });
    });
  }, [active, canTeamRules, teamsCatalog, user?.id]);

  // Reset transient selection state when switching agent or thread
  useEffect(() => {
    setSelectedItems([]);
    setMultiSelectMode(false);
    setSelectionPopover(null);
  }, [activeAgentId, activeThreadId]);

  // Dismiss popover / selection basket via Escape or clicking outside
  useEffect(() => {
    if (!active) return;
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
  }, [active, selectionPopover, isSelecting]);

  const clearBrowserSelection = useCallback(() => {
    setSelectionPopover(null);
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  const handleTextSelection = useCallback(
    (e: SyntheticEvent) => {
      if (!active) return;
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
      const host = hostRef.current;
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
      if (rect.width === 0 && rect.height === 0) return;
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
    [active, hostRef],
  );

  const togglePickItem = useCallback((item: SelectedCaptureItem) => {
    setSelectedItems((prev) =>
      prev.some((it) => it.key === item.key)
        ? prev.filter((it) => it.key !== item.key)
        : [...prev, item],
    );
  }, []);

  const addSnippetToBasket = useCallback(
    (snippetText: string) => {
      const clean = snippetText.trim();
      if (!clean) return;
      setMultiSelectMode(true);
      setSelectedItems((prev) => {
        if (prev.some((it) => it.text === clean)) return prev;
        return [
          ...prev,
          {
            key: `snip:${Date.now()}:${prev.length}`,
            label: t("chat.teamBridge.excerpt", "划词摘录"),
            text: clean,
            threadId: activeThreadId ?? undefined,
          },
        ];
      });
      clearBrowserSelection();
    },
    [activeThreadId, clearBrowserSelection, t],
  );

  const promoteStatement = useCallback(
    async (
      key: string,
      statement: string,
      opts?: { threadId?: string; msgPk?: number; isUser?: boolean },
    ) => {
      if (!canTeamRules || promotingKey) return;
      const clean = statement.trim();
      if (!clean) return;
      setPromotingKey(key);
      try {
        const created = await aiTeamApi.promoteMyAiRule({
          title: clean.slice(0, 18),
          statement: clean,
          thread_id: opts?.threadId,
          msg_pk: opts?.isUser ? opts.msgPk : undefined,
          team_id: activeTeamId,
        });
        setRequirements((prev) => [
          created,
          ...prev.filter((r) => r.req_id !== created.req_id),
        ]);
        setLocalSavedKeys((prev) => new Set(prev).add(key));
        markTourStepDoneInStore(user?.id ?? null, "define_rule");
        antMessage.success(
          t("chat.teamBridge.saved", "已记为团队要求，新任务会自动按此执行"),
        );
      } catch (err) {
        antMessage.error(
          err instanceof Error
            ? err.message
            : t("chat.teamBridge.saveFailed", "保存团队要求失败"),
        );
      } finally {
        setPromotingKey(null);
      }
    },
    [activeTeamId, canTeamRules, promotingKey, user?.id, t],
  );

  const tourUserId = user?.id ?? null;
  const availableTourSteps = useMemo(
    () =>
      filterTourSteps({
        canChat: true,
        canTeamTasks,
        canTeamExp: canTeamRules,
      }),
    [canTeamTasks, canTeamRules],
  );
  const {
    tourState,
    setMinimized: setTourMinimized,
    setActive: setTourActive,
    updateTour,
  } = useAiTeamTourState(tourUserId, active);
  const [tourFinishOpen, setTourFinishOpen] = useState(false);
  const tourTimerRef = useRef<number | null>(null);

  const safeTourIdx =
    availableTourSteps.length > 0
      ? Math.min(tourState.stepIdx, availableTourSteps.length - 1)
      : 0;
  const currentTourStep = availableTourSteps[safeTourIdx];

  const openTaskFromText = useCallback(
    (promptText: string) => {
      if (!canTeamTasks) return;
      onOpenTask?.(promptText, {
        preserveComposer: true,
        onCreated: () => {
          markTourStepDoneInStore(tourUserId, "create_task", {
            advanceToStepId: "revise_diff",
            steps: availableTourSteps,
          });
        },
      });
    },
    [availableTourSteps, canTeamTasks, onOpenTask, tourUserId],
  );

  const handleBatchPromote = useCallback(async () => {
    if (!canTeamRules || selectedItems.length === 0 || promotingKey) return;
    const combinedText =
      selectedItems.length === 1
        ? selectedItems[0].text
        : selectedItems.map((it) => it.text.trim()).join("\n");
    const first = selectedItems[0];
    await promoteStatement("batch", combinedText, {
      threadId: first.threadId,
      msgPk: selectedItems.length === 1 ? first.msgPk : undefined,
      isUser: selectedItems.length === 1 ? first.isUser : false,
    });
    setLocalSavedKeys((prev) => {
      const next = new Set(prev);
      for (const it of selectedItems) next.add(it.key);
      return next;
    });
    setSelectedItems([]);
    setMultiSelectMode(false);
  }, [canTeamRules, promoteStatement, promotingKey, selectedItems]);

  const handleBatchTurnIntoTask = useCallback(() => {
    if (!canTeamTasks || selectedItems.length === 0) return;
    const combinedPrompt =
      selectedItems.length === 1
        ? selectedItems[0].text
        : selectedItems
            .map((it, idx) => `${idx + 1}. 【${it.label}】${it.text.trim()}`)
            .join("\n\n");
    openTaskFromText(combinedPrompt);
    setSelectedItems([]);
    setMultiSelectMode(false);
  }, [canTeamTasks, openTaskFromText, selectedItems]);

  const exitMultiSelect = useCallback(() => {
    setSelectedItems([]);
    setMultiSelectMode(false);
  }, []);

  const renderMessageActions = useCallback(
    (msg: EmbeddedMessageSlotMeta) => {
      if (!active) return null;
      const cleanText = msg.content.trim();
      if (!cleanText || msg.isError || isChatStreamError(cleanText)) {
        return null;
      }
      const key = `chat:${msg.msgPk ?? msg.id ?? cleanText.slice(0, 24)}`;
      const matchedReq = msg.msgPk
        ? requirements.find(
            (r) => r.source_msg_pk === msg.msgPk && r.status === "active",
          )
        : requirements.find(
            (r) => r.statement.trim() === cleanText && r.status === "active",
          );
      const isSaved = Boolean(matchedReq) || localSavedKeys.has(key);
      const isPicked = selectedItems.some((it) => it.key === key);
      const isUser = msg.role === "user";
      const speakerLabel = isUser
        ? currentUserName
        : activeAgentName || t("chat.teamBridge.assistant", "AI 助手");

      if (isSelecting) {
        return (
          <div data-smart-capture-ui="true" className={styles.msgTeamActionBar}>
            <button
              type="button"
              aria-pressed={isPicked}
              aria-label={
                isPicked
                  ? t("chat.teamBridge.unpick", "取消勾选此条消息")
                  : t("chat.teamBridge.pick", "勾选此条消息")
              }
              className={`${styles.msgCaptureIconBtn} ${
                isPicked ? styles.msgCaptureIconBtnPicked : ""
              }`}
              onClick={() =>
                togglePickItem({
                  key,
                  label: speakerLabel,
                  text: cleanText,
                  threadId: activeThreadId ?? undefined,
                  msgPk: msg.msgPk,
                  isUser,
                })
              }
            >
              {isPicked ? <CheckSquare size={13} /> : <Square size={13} />}
              {isPicked && <span>{t("chat.teamBridge.picked", "已选")}</span>}
            </button>
          </div>
        );
      }

      const menuItems: MenuProps["items"] = [];
      if (canTeamTasks) {
        menuItems.push({
          key: "task",
          icon: <Sparkles size={14} />,
          label: t("chat.teamBridge.toTask", "交给团队做成任务"),
          onClick: () => openTaskFromText(cleanText),
        });
      }
      if (canTeamRules && !isSaved) {
        menuItems.push({
          key: "rule",
          icon: <Shield size={14} />,
          label: t("chat.teamBridge.toRule", "记为团队要求"),
          disabled: promotingKey === key,
          onClick: () =>
            void promoteStatement(key, cleanText, {
              threadId: activeThreadId ?? undefined,
              msgPk: msg.msgPk,
              isUser,
            }),
        });
      }
      if (menuItems.length > 0) {
        menuItems.push({ type: "divider" });
      }
      menuItems.push({
        key: "multiselect",
        icon: <ListChecks size={14} />,
        label: t("chat.teamBridge.combine", "多选组合流转…"),
        onClick: () => {
          setMultiSelectMode(true);
          togglePickItem({
            key,
            label: speakerLabel,
            text: cleanText,
            threadId: activeThreadId ?? undefined,
            msgPk: msg.msgPk,
            isUser,
          });
        },
      });

      return (
        <div data-smart-capture-ui="true" className={styles.msgTeamActionBar}>
          {isSaved && (
            <span className={styles.msgSavedMicroBadge}>
              <Check size={11} />
              <span>{t("chat.teamBridge.ruleSaved", "已记为团队要求")}</span>
            </span>
          )}
          <Dropdown
            trigger={["click"]}
            placement={isUser ? "bottomRight" : "bottomLeft"}
            menu={{ items: menuItems }}
          >
            <button
              type="button"
              data-tour-target="chat-promote-btn"
              aria-label={t("chat.teamBridge.label", "流转到团队")}
              title={t(
                "chat.teamBridge.hint",
                "流转到团队（转为任务 / 记为要求 / 多选组合）",
              )}
              className={styles.msgCaptureIconBtn}
            >
              <Sparkles size={13} />
            </button>
          </Dropdown>
        </div>
      );
    },
    [
      active,
      activeAgentName,
      activeThreadId,
      canTeamRules,
      canTeamTasks,
      currentUserName,
      isSelecting,
      localSavedKeys,
      openTaskFromText,
      promoteStatement,
      promotingKey,
      requirements,
      selectedItems,
      togglePickItem,
      t,
    ],
  );

  const selectionBanner =
    active && isSelecting ? (
      <div
        role="region"
        aria-label={t("chat.teamBridge.basket", "已选取上下文工作台")}
        data-smart-capture-ui="true"
        className={styles.smartCaptureTopBar}
      >
        <div className={styles.smartCaptureSummary}>
          <span className={styles.smartCaptureCountOrb}>
            <Layers size={12} />
          </span>
          <strong>
            {selectedItems.length > 0
              ? t("chat.teamBridge.total", {
                  count: selectedItems.length,
                  defaultValue: "已选 {{count}} 段内容",
                })
              : t(
                  "chat.teamBridge.empty",
                  "多选模式：点击消息旁勾选框即可加入",
                )}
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
                  aria-label={t("chat.teamBridge.remove", {
                    index: idx + 1,
                    defaultValue: "移除第 {{index}} 条选取",
                  })}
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
            {t("chat.teamBridge.leave", "退出多选")}
          </button>
          {canTeamRules && (
            <button
              type="button"
              disabled={Boolean(promotingKey) || selectedItems.length === 0}
              className={styles.smartCaptureSecondaryBtn}
              onClick={() => void handleBatchPromote()}
            >
              <Shield size={13} />
              <span>
                {selectedItems.length > 1
                  ? t("chat.teamBridge.mergeRule", "合并记为团队要求")
                  : t("chat.teamBridge.toRule", "记为团队要求")}
              </span>
            </button>
          )}
          {canTeamTasks && (
            <button
              type="button"
              disabled={selectedItems.length === 0}
              className={styles.smartCapturePrimaryBtn}
              onClick={handleBatchTurnIntoTask}
            >
              <Sparkles size={13} />
              <span>
                {selectedItems.length > 1
                  ? t("chat.teamBridge.mergeTask", "合并交给团队做任务")
                  : t("chat.teamBridge.toTask", "交给团队做成任务")}
              </span>
            </button>
          )}
        </div>
      </div>
    ) : null;

  const selectionFloatingBar =
    active && selectionPopover ? (
      <div
        role="toolbar"
        aria-label={t("chat.teamBridge.selection", "划词快捷采纳")}
        data-smart-capture-ui="true"
        data-smart-capture-popover="true"
        className={styles.selectionFloatingBar}
        style={{ top: selectionPopover.top, left: selectionPopover.left }}
        onMouseDown={(e) => e.preventDefault()}
      >
        <span className={styles.selectionCharBadge}>
          <Sparkles size={11} />
          <span>
            {t("chat.teamBridge.letters", {
              count: selectionPopover.text.length,
              defaultValue: "已选 {{count}} 字",
            })}
          </span>
        </span>
        <span className={styles.selectionBarDivider} aria-hidden="true" />
        <button
          type="button"
          className={styles.selectionBarBtn}
          onClick={() => addSnippetToBasket(selectionPopover.text)}
        >
          <Plus size={12} />
          <span>{t("chat.teamBridge.add", "加入选取")}</span>
        </button>
        {canTeamRules && (
          <button
            type="button"
            disabled={Boolean(promotingKey)}
            className={styles.selectionBarBtn}
            onClick={() => {
              const text = selectionPopover.text;
              clearBrowserSelection();
              void promoteStatement(`snip:${text.slice(0, 24)}`, text, {
                threadId: activeThreadId ?? undefined,
              });
            }}
          >
            <Shield size={12} />
            <span>{t("chat.teamBridge.toRule", "记为团队要求")}</span>
          </button>
        )}
        {canTeamTasks && (
          <button
            type="button"
            className={`${styles.selectionBarBtn} ${styles.selectionBarBtnPrimary}`}
            onClick={() => {
              const text = selectionPopover.text;
              clearBrowserSelection();
              openTaskFromText(text);
            }}
          >
            <Sparkles size={12} />
            <span>{t("chat.teamBridge.toTask", "交给团队做成任务")}</span>
          </button>
        )}
      </div>
    ) : null;

  const titleBarAction =
    active && !isSelecting ? (
      <button
        type="button"
        className={styles.titleMultiSelectBtn}
        onClick={() => setMultiSelectMode(true)}
        title={t(
          "chat.teamBridge.multiHint",
          "勾选多条对话内容，合并记为团队要求或发起团队任务",
        )}
      >
        <ListChecks size={13} />
        <span>{t("chat.teamBridge.multi", "团队流转")}</span>
      </button>
    ) : null;

  useEffect(() => {
    const timerRef = tourTimerRef;
    if (
      !active ||
      !tourState.active ||
      tourState.minimized ||
      taskModalOpen ||
      currentTourStep?.targetNav !== "chat"
    ) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      clearTourSpotlights();
      return;
    }
    const targets = hasMessages
      ? ["chat-promote-btn", "chat-composer"]
      : ["chat-composer"];
    highlightTourTargets(targets, { timerRef });
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      clearTourSpotlights();
    };
  }, [
    active,
    tourState.active,
    tourState.minimized,
    taskModalOpen,
    currentTourStep?.targetNav,
    hasMessages,
    activeAgentId,
    activeThreadId,
  ]);

  const handleTourFocusTarget = useCallback(
    (idx: number) => {
      const step = availableTourSteps[idx];
      if (!step) return;
      if (step.targetNav === "chat") {
        if (!hasMessages) {
          onFocusComposer?.();
          highlightTourTargets(["chat-composer"], {
            focusTarget: true,
            timerRef: tourTimerRef,
          });
        } else {
          highlightTourTargets(["chat-promote-btn", "chat-composer"], {
            focusTarget: true,
            timerRef: tourTimerRef,
          });
        }
        return;
      }
      updateTour({
        active: true,
        minimized: false,
        stepIdx: idx,
      });
      navigate(
        step.targetNav === "exp" ? "/octop-bot/experiences" : "/octop-bot",
      );
    },
    [availableTourSteps, hasMessages, navigate, onFocusComposer, updateTour],
  );

  const handleTourGoToStep = useCallback(
    (idx: number) => {
      if (availableTourSteps.length === 0) return;
      const safeIdx = Math.max(0, Math.min(availableTourSteps.length - 1, idx));
      const step = availableTourSteps[safeIdx];
      updateTour({
        active: true,
        minimized: false,
        stepIdx: safeIdx,
      });
      if (step && step.targetNav !== "chat") {
        navigate(
          step.targetNav === "exp" ? "/octop-bot/experiences" : "/octop-bot",
        );
      }
    },
    [availableTourSteps, navigate, updateTour],
  );

  const tourDock =
    active &&
    availableTourSteps.length > 0 &&
    (tourState.active || tourFinishOpen) ? (
      <GuidedTourDock
        steps={availableTourSteps}
        placement="chat"
        canChat
        canTeamTasks={canTeamTasks}
        canTeamExp={canTeamRules}
        tourActive={tourState.active}
        tourMinimized={tourState.minimized}
        tourStepIdx={safeTourIdx}
        tourCompletedIds={tourState.completed}
        tourWelcomeOpen={false}
        tourFinishOpen={tourFinishOpen}
        occluded={taskModalOpen}
        needsChatFirst={currentTourStep?.id === "define_rule" && !hasMessages}
        onSetMinimized={setTourMinimized}
        onSetActive={setTourActive}
        onSetWelcomeOpen={() => undefined}
        onSetFinishOpen={setTourFinishOpen}
        onStartTour={() => {
          updateTour({
            active: true,
            minimized: false,
            stepIdx: 0,
          });
        }}
        onResumeTour={() => {
          updateTour({
            active: true,
            minimized: false,
            stepIdx: safeTourIdx,
          });
        }}
        onGoToStep={handleTourGoToStep}
        onFocusStepTarget={handleTourFocusTarget}
        onOpenNewTask={() => {
          updateTour({
            active: true,
            minimized: false,
            stepIdx: 1,
          });
          navigate("/octop-bot");
        }}
        onJumpToRules={() => {
          setTourFinishOpen(false);
          updateTour({ active: false, minimized: false });
          if (canTeamRules) navigate("/octop-bot/experiences");
        }}
        onJumpToBoard={() => {
          setTourFinishOpen(false);
          updateTour({ active: false, minimized: false });
          if (canTeamTasks) navigate("/octop-bot");
        }}
      />
    ) : null;

  return {
    active,
    isSelecting,
    dismissSelectionPopover: () => setSelectionPopover(null),
    handleTextSelection,
    renderMessageActions,
    selectionBanner,
    selectionFloatingBar,
    titleBarAction,
    tourDock,
  };
}
