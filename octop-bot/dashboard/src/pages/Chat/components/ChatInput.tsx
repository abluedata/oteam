import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  forwardRef,
  useImperativeHandle,
} from "react";
import { TransferHint } from "./HandoffMaterial";
import { useTranslation } from "react-i18next";
import { useEmbeddedChat } from "../ChatRouteContext";
import { App } from "antd";
import cx from "classnames";

import { useIsMobile } from "../../../hooks/useIsMobile";
import {
  isPwaDisplay,
  needsComposerVisualViewportFix,
} from "../../../hooks/viewport";
import { useKeepInVisualViewport } from "../../../hooks/useKeepInVisualViewport";
import { useSlashCommands } from "../../../hooks/useSlashCommands";
import SlashCommandMenu from "./SlashCommandMenu";
import { usePromptCompletion } from "../../../components/PromptCompletion";
import { usePromptPolish } from "../../../components/PromptPolish";
import type { ChatAttachment } from "../hooks/useChat";
import type { ChatAgentOption } from "./ExpertAgentAvatar";
import type { AgentSubagentSummary } from "../../../api/modules/subagents";
import MentionPickerMenu from "./MentionPickerMenu";
import { ComposerTypingEffect } from "../../../components/ComposerTypingEffect";
import ChatInputPreviewBar from "./ChatInputPreviewBar";
import ChatInputActionsRow from "./ChatInputActionsRow";
import ChatQueuedMessages from "./ChatQueuedMessages";
import { useVoiceInput } from "../../../hooks/useVoiceInput";
import { useChatAttachments } from "../hooks/useChatAttachments";
import { onSteerRestore } from "../hooks/chatStore";
import { useSlashMentionInput } from "../hooks/useSlashMentionInput";
import { ContextNotice } from "./ContextNotice";
import { isSlashCommandText } from "../utils/slashText";
import {
  ensureExpertMentions,
  toggleExpertMention,
} from "../utils/expertMention";
import {
  insertSkillSlash,
  materializeSkillSlashes,
  parseSkillSlugsInText,
  type SkillTokenRef,
} from "../utils/skillSlash";
import { useSkillDisplayName } from "../../Agent/Skills/skillDisplayNames";
import { readInputDraft, writeInputDraft } from "../hooks/chatStore";
import {
  buildComposerContext,
  resolveTurnModelRef,
} from "../utils/chatMessages";
import type { ChatInputHandle, ChatInputProps } from "./chatInputTypes";
import styles from "../index.module.less";

export type { ChatInputHandle, ChatInputProps };

const ChatInput = forwardRef<ChatInputHandle, ChatInputProps>(
  function ChatInput(
    {
      botName,
      messages,
      isCoordinationChat,
      chiefChat = false,
      handoff,
      workspaceModel,
      onSend,
      onQueue,
      queuedItems = [],
      onRemoveQueued,
      onReclaimQueued,
      onSteerQueued,
      onCancel,
      onNewChat,
      onUserInput,
      browserRecording,
      browserReplayBusy,
      browserLastRecordingId,
      onStartBrowserRecording,
      onStopBrowserRecording,
      onReplayBrowserRecording,
      isStreaming,
      holdSend = false,
      isTeam = false,
      disabled,
      initialText = "",
      onComposerCleared,
      onSideChat,
      onPublishTask,
      availableModels,
      selectedModel,
      modelPreference,
      onModelChange,
      reasoningMode = "auto",
      reasoningEffort = null,
      onReasoningChange,
      conversationMode = "craft",
      onConversationModeChange,
      sessionModes,
      sessionMode,
      onSessionModeChange,
      smartAvailable,
      hitlPolicy,
      onHitlPolicyChange,
      lockThreadSettings = false,
      availableConnectors,
      selectedConnectors = [],
      onConnectorsChange,
      availableKnowledgeBases,
      selectedKnowledgeBaseIds = [],
      onKnowledgeBaseIdsChange,
      availableSkills,
      availableAgents = [],
      // Default ``availableExperts`` to the full projection so older callers
      // (and tests) keep working. Production callers in ``Chat/index.tsx``
      // explicitly pass the filtered list — keep that explicit to avoid
      // accidentally re-surfacing stopped experts in the @-picker.
      availableExperts = availableAgents,
      availableSubagents = [],
      agentId,
      threadId,
      defaultModel,
      contextUsedTokens = null,
      contextControl,
      contextMaxTokens = 128_000,
      leading = null,
      decisionSaved = 0,
      managed = false,
    },
    ref,
  ) {
    const { t, i18n } = useTranslation();
    const chatHost = useEmbeddedChat();
    const { modal, message: antMessage } = App.useApp();
    const { commands: slashCommands, labelFor } = useSlashCommands("ui");
    const skillDisplayName = useSkillDisplayName();
    const isMobile = useIsMobile();
    const shellRef = useRef<HTMLDivElement>(null);
    const [nativeDropActive, setNativeDropActive] = useState(false);
    useEffect(() => {
      const el = shellRef.current;
      if (!el) return;
      const sync = () => {
        setNativeDropActive(el.classList.contains("file-drop-target-active"));
      };
      const observer = new MutationObserver(sync);
      observer.observe(el, {
        attributes: true,
        attributeFilter: ["class"],
      });
      return () => observer.disconnect();
    }, []);
    const keepComposerInView =
      typeof window !== "undefined" &&
      !isPwaDisplay() &&
      (isMobile || needsComposerVisualViewportFix());
    useKeepInVisualViewport(shellRef, keepComposerInView);
    const [text, setText] = useState(
      () => initialText || readInputDraft(agentId, threadId),
    );
    // Track whether the user has manually edited the text after a prefill.
    // Once they start editing, we must not overwrite their input with a new
    // initialText value (e.g. from a parent re-render or a stale effect).
    const userHasEditedRef = useRef(false);
    // After submit, ignore one re-application of this exact initialText value
    // (parent may still hold the prefill string in a ref across the next render).
    const ignoreInitialTextRef = useRef<string | null>(null);

    const setComposerText = useCallback((value: string) => {
      userHasEditedRef.current = true;
      setText(value);
    }, []);

    const textRef = useRef(text);
    useEffect(() => {
      textRef.current = text;
    }, [text]);
    // Text that existed before the current voice session started; the session's
    // (possibly still refining) transcript is appended to it on every update.
    const voiceBaselineRef = useRef("");

    const applyVoiceText = useCallback(
      (spoken: string) => {
        const base = voiceBaselineRef.current.trim();
        const next = spoken.trim();
        setText(base ? (next ? `${base} ${next}` : base) : next);
        userHasEditedRef.current = true;
        onUserInput?.();
      },
      [onUserInput],
    );
    const {
      recording,
      transcribing,
      realtime: realtimeVoice,
      start: startVoice,
      stop: stopVoice,
      toggle: toggleVoice,
    } = useVoiceInput({
      onStart: () => {
        voiceBaselineRef.current = textRef.current;
      },
      onInterim: applyVoiceText,
      onText: applyVoiceText,
    });
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const {
      attachments,
      uploading,
      dragOver,
      fileInputRef,
      folderInputRef,
      handleFileSelect,
      handleFolderSelect,
      handleFileChange,
      removeAttachment,
      clearAttachments,
      restoreAttachments,
      handlePaste,
      handleDragEnter,
      handleDragLeave,
      handleDragOver,
      handleDrop,
    } = useChatAttachments(agentId, handoff, chiefChat);
    const attachmentsRef = useRef(attachments);
    attachmentsRef.current = attachments;

    // Expose an imperative handle so the parent can push a new prefill without
    // triggering a prop change that would cause a re-render cascade.
    useImperativeHandle(
      ref,
      () => ({
        insertQuote: (quote: string) => {
          userHasEditedRef.current = true;
          setText((draft) => quote + draft);
          requestAnimationFrame(() => {
            const el = textareaRef.current;
            el?.focus();
            el?.setSelectionRange(el.value.length, el.value.length);
          });
        },
        setPrefillText: (newText: string) => {
          userHasEditedRef.current = false;
          ignoreInitialTextRef.current = null;
          prevInitialTextRef.current = newText;
          setText(newText);
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        },
        setPrefillComposer: (
          newText: string,
          nextAttachments?: ChatAttachment[],
        ) => {
          userHasEditedRef.current = false;
          ignoreInitialTextRef.current = null;
          prevInitialTextRef.current = newText;
          setText(newText);
          if (nextAttachments && nextAttachments.length > 0) {
            restoreAttachments(
              nextAttachments.map((attachment) => ({ ...attachment })),
            );
          } else {
            clearAttachments();
          }
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        },
        focusComposer: () => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        },
      }),
      [clearAttachments, restoreAttachments],
    );

    // When the parent passes a non-empty initialText after mount (e.g. navigated
    // from cron-jobs), update the input value and move the cursor to the end.
    // Only fires when initialText actually changes AND the user hasn't started
    // editing yet (prevents overwriting mid-edit content).
    const prevInitialTextRef = useRef(initialText);
    const composerKey = `${agentId ?? ""}:${threadId ?? ""}`;
    const prevComposerKeyRef = useRef(composerKey);
    const [submittingKey, setSubmittingKey] = useState<string | null>(null);
    useEffect(() => {
      if (
        ignoreInitialTextRef.current !== null &&
        initialText === ignoreInitialTextRef.current
      ) {
        // Stale post-submit prop — acknowledge without restoring cleared text.
        ignoreInitialTextRef.current = null;
        prevInitialTextRef.current = initialText;
        return;
      }
      if (ignoreInitialTextRef.current !== null) {
        // A different (or empty) prop arrived — stop ignoring.
        ignoreInitialTextRef.current = null;
      }
      if (
        initialText &&
        initialText !== prevInitialTextRef.current &&
        !userHasEditedRef.current
      ) {
        prevInitialTextRef.current = initialText;
        setText(initialText);
        // Focus the textarea so the user can immediately start editing
        setTimeout(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }, 50);
      }
    }, [initialText]);

    // Restore per-thread draft when switching conversations or remounting.
    useEffect(() => {
      if (composerKey === prevComposerKeyRef.current) return;
      prevComposerKeyRef.current = composerKey;
      userHasEditedRef.current = false;
      ignoreInitialTextRef.current = null;
      prevInitialTextRef.current = "";
      setText(readInputDraft(agentId, threadId));
      clearAttachments();
    }, [agentId, threadId, composerKey, clearAttachments]);

    useEffect(() => {
      if (handoff) return;
      return onSteerRestore((event) => {
        if (threadId && event.sessionId && event.sessionId !== threadId) {
          return;
        }
        if (event.applyToComposer === false) {
          if (event.reason === "already_drained") {
            antMessage.info(t("chat.steer.alreadyDrained"));
          } else {
            antMessage.warning(
              t("chat.steer.rejected", {
                reason: t(`chat.steer.reasons.${event.reason}`, {
                  defaultValue: event.reason,
                }),
              }),
            );
          }
          return;
        }
        const reasonLabel =
          event.reason === "withdrawn"
            ? t("chat.steer.withdrawn")
            : t("chat.steer.rejected", {
                reason: t(`chat.steer.reasons.${event.reason}`, {
                  defaultValue: event.reason,
                }),
              });
        if (event.reason === "withdrawn") antMessage.success(reasonLabel);
        else antMessage.warning(reasonLabel);
        const apply = () => {
          userHasEditedRef.current = true;
          setText(event.text);
          restoreAttachments(event.attachments ?? []);
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        };
        if (text.trim() || attachments.length > 0) {
          modal.confirm({
            title: t("chat.queue.reclaimOverwriteTitle"),
            content: t("chat.queue.reclaimOverwrite"),
            okText: t("common.confirm", "确认"),
            cancelText: t("common.cancel", "取消"),
            onOk: apply,
          });
          return;
        }
        apply();
      });
    }, [
      threadId,
      text,
      attachments,
      t,
      antMessage,
      modal,
      restoreAttachments,
      handoff,
    ]);

    // Persist draft while typing so leaving /chat and returning keeps content.
    useEffect(() => {
      return () => writeInputDraft(agentId, threadId, textRef.current);
    }, [agentId, threadId]);

    useEffect(() => {
      if (!agentId) return;
      const timer = window.setTimeout(() => {
        writeInputDraft(agentId, threadId, text);
      }, 250);
      return () => window.clearTimeout(timer);
    }, [text, agentId, threadId]);
    const submitRef = useRef<() => void>(() => {});

    const MIN_TEXTAREA_HEIGHT = chiefChat ? 28 : isMobile ? 42 : 78;

    const {
      slashMenuOpen,
      slashMenuIndex,
      setSlashMenuIndex,
      mentionMenuOpen,
      mentionMenuIndex,
      setMentionMenuIndex,
      mentionQuery,
      mentionAgents,
      slashMenuFlat,
      slashMenuGroups,
      slashPickerGroups,
      slashMenuItems,
      mentionItems,
      filesLoading,
      filesError,
      filesTruncated,
      runSlashCommand,
      matchSlashCommand,
      handleMentionSelect,
      handleSlashSelect,
      handleTextChange,
      handleKeyDown,
    } = useSlashMentionInput({
      text,
      setText: setComposerText,
      textareaRef,
      slashCommands: handoff ? [] : slashCommands,
      labelFor,
      locale: i18n.language,
      availableSkills,
      availableConnectors,
      availableExperts,
      availableSubagents,
      agentId: handoff ? undefined : agentId,
      selectedConnectors,
      onConnectorsChange,
      onSend,
      onNewChat,
      onCancel,
      isStreaming,
      onSubmitRef: submitRef,
      enterToSend: !isMobile,
      slashMenuEnabled: !managed,
    });

    const skillTokenRefs = useMemo<SkillTokenRef[]>(
      () =>
        (availableSkills ?? []).map((skill) => ({
          slug: skill.slug,
          label: skillDisplayName(skill),
          emoji: skill.emoji,
        })),
      [availableSkills, skillDisplayName],
    );

    const insertSkillCommand = useCallback(
      (slug: string) => {
        userHasEditedRef.current = true;
        const ref =
          skillTokenRefs.find(
            (item) => item.slug.toLowerCase() === slug.toLowerCase(),
          ) ?? ({ slug } satisfies SkillTokenRef);
        const next = insertSkillSlash(text, ref);
        setText(next);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.length, next.length);
        });
      },
      [text, skillTokenRefs],
    );

    const selectedSkillSlugs = useMemo(
      () => parseSkillSlugsInText(text, skillTokenRefs),
      [text, skillTokenRefs],
    );

    const insertExpertMention = useCallback(
      (agent: ChatAgentOption) => {
        userHasEditedRef.current = true;
        const next = toggleExpertMention(text, agent.name);
        setText(next.text);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.cursor, next.cursor);
        });
      },
      [text],
    );

    const insertSubagentMention = useCallback(
      (subagent: AgentSubagentSummary) => {
        userHasEditedRef.current = true;
        const next = toggleExpertMention(text, subagent.slug);
        setText(next.text);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.cursor, next.cursor);
        });
      },
      [text],
    );

    const resetComposerAfterSubmit = useCallback(
      (prevHeight: number, submittedText: string) => {
        textRef.current = "";
        setText("");
        writeInputDraft(agentId, threadId, "");
        clearAttachments();
        userHasEditedRef.current = false;
        // Parent may re-pass the same prefill as initialText on the next render
        // (skill-card / cron keep it in a ref). Ignore that exact value once.
        ignoreInitialTextRef.current = submittedText;
        prevInitialTextRef.current = initialText;
        onComposerCleared?.();
        requestAnimationFrame(() => {
          const ta = textareaRef.current;
          if (ta && prevHeight > MIN_TEXTAREA_HEIGHT) {
            ta.style.transition = "none";
            ta.style.height = `${prevHeight}px`;
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            ta.offsetHeight;
            ta.style.transition = "";
            ta.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
          }
        });
      },
      [
        agentId,
        threadId,
        clearAttachments,
        MIN_TEXTAREA_HEIGHT,
        initialText,
        onComposerCleared,
      ],
    );

    const pendingUpload = (handoff || chiefChat) && uploading;
    const submitMessage = useCallback(
      async (send = onSend) => {
        if (submittingKey === composerKey || pendingUpload) return;
        const trimmed = text.trim();
        if ((!trimmed && attachments.length === 0) || disabled) return;
        const wireText = materializeSkillSlashes(
          trimmed,
          skillTokenRefs,
        ).trim();
        if (
          onSideChat &&
          /^\/side(?:\s|$)/i.test(wireText) &&
          !attachments.length
        ) {
          onSideChat(wireText.slice(5).trim());
          resetComposerAfterSubmit(0, trimmed);
          return;
        }
        const slashItem = handoff ? null : matchSlashCommand(wireText);
        if (slashItem && slashItem.spec.client_action !== "none") {
          // Slash actions are never queued — run immediately or leave input alone.
          if (isStreaming || holdSend) return;
          runSlashCommand(slashItem);
          return;
        }
        const ta = textareaRef.current;
        const prevHeight = ta ? ta.getBoundingClientRect().height : 0;

        const key = prevComposerKeyRef.current;
        let accepted;
        if ((isStreaming && !isTeam) || holdSend) {
          if (!onQueue) return;
          const result = onQueue({
            text: wireText,
            attachments: attachments.length > 0 ? attachments : undefined,
            composerContext: buildComposerContext({
              skills: selectedSkillSlugs,
              connectors: selectedConnectors,
              knowledgeBaseIds: selectedKnowledgeBaseIds,
              selectedModel,
              reasoningMode,
              reasoningEffort,
            }),
            modelRef: resolveTurnModelRef(selectedModel, defaultModel),
          });
          if (result === "full") {
            antMessage.warning(t("chat.queue.full"));
            return;
          }
          if (result === "empty") return;
          accepted = result;
        } else {
          accepted = send(
            wireText,
            attachments.length > 0 ? attachments : undefined,
          );
        }
        if (accepted === false) return;
        if (accepted instanceof Promise) {
          setSubmittingKey(key);
          try {
            if (!(await accepted)) return;
          } finally {
            setSubmittingKey((current) => (current === key ? null : current));
          }
          if (prevComposerKeyRef.current !== key) {
            if (readInputDraft(agentId, threadId) === text)
              writeInputDraft(agentId, threadId, "");
            return;
          }
          const current = attachmentsRef.current;
          if (
            textRef.current !== text ||
            current.length !== attachments.length ||
            current.some((item, index) => item !== attachments[index])
          )
            return;
        }
        resetComposerAfterSubmit(prevHeight, trimmed);
      },
      [
        agentId,
        threadId,
        submittingKey,
        pendingUpload,
        handoff,
        antMessage,
        composerKey,
        text,
        attachments,
        onSend,
        onSideChat,
        onQueue,
        disabled,
        isStreaming,
        holdSend,
        isTeam,
        matchSlashCommand,
        runSlashCommand,
        resetComposerAfterSubmit,
        selectedConnectors,
        selectedKnowledgeBaseIds,
        selectedSkillSlugs,
        skillTokenRefs,
        selectedModel,
        reasoningMode,
        reasoningEffort,
        defaultModel,
        t,
      ],
    );

    submitRef.current = submitMessage;

    const handleReclaimQueued = useCallback(
      (id: string) => {
        if (!onReclaimQueued) return;
        const apply = () => {
          const item = onReclaimQueued(id);
          if (!item) return;
          userHasEditedRef.current = true;
          const ctx = item.composerContext;
          const restoredText =
            ctx?.targetAgents && ctx.targetAgents.length > 0
              ? ensureExpertMentions(
                  item.text,
                  ctx.targetAgents,
                  availableAgents,
                )
              : item.text;
          setText(restoredText);
          restoreAttachments(item.attachments ?? []);
          if (ctx) {
            onConnectorsChange?.(ctx.connectors ?? []);
            onKnowledgeBaseIdsChange?.(ctx.knowledgeBaseIds ?? []);
            if (ctx.model !== undefined) {
              onModelChange?.(ctx.model);
            } else if (item.modelRef !== undefined) {
              onModelChange?.(item.modelRef);
            }
            if (ctx.reasoningMode !== undefined) {
              onReasoningChange?.(
                ctx.reasoningMode,
                ctx.reasoningEffort || null,
              );
            }
          } else if (item.modelRef !== undefined) {
            onModelChange?.(item.modelRef);
          }
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        };

        if (text.trim() || attachments.length > 0) {
          modal.confirm({
            title: t("chat.queue.reclaimOverwriteTitle"),
            content: t("chat.queue.reclaimOverwrite"),
            okText: t("common.confirm", "确认"),
            cancelText: t("common.cancel", "取消"),
            onOk: apply,
          });
          return;
        }
        apply();
      },
      [
        onReclaimQueued,
        modal,
        restoreAttachments,
        text,
        attachments.length,
        t,
        onConnectorsChange,
        onKnowledgeBaseIdsChange,
        onModelChange,
        onReasoningChange,
        availableAgents,
      ],
    );

    // Pixel Avatar: listen for user input.
    useEffect(() => {
      if (onUserInput && text.length > 0) {
        onUserInput();
      }
    }, [text, onUserInput]);

    const adjustHeight = useCallback(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      if (chiefChat && !ta.value) {
        // Never measure wrapping placeholder text in the hidden split pane.
        ta.style.height = MIN_TEXTAREA_HEIGHT + "px";
        return;
      }
      // Measure the content height on a detached clone instead of collapsing
      // the live textarea to height:"auto". That transient shrink reflows the
      // flex layout and makes the message list viewport (a sibling above the
      // composer) grow for a moment; browsers clamp the list scrollTop to the
      // larger viewport and the clamp STICKS after the height is restored —
      // while a reply streams, follow-pins then snap the list back down, i.e.
      // the per-keystroke up/down jitter. A clone never touches live layout.
      const target = (() => {
        const clone = ta.cloneNode(false) as HTMLTextAreaElement;
        clone.value = ta.value;
        const rect = ta.getBoundingClientRect();
        clone.style.cssText = [
          "position:fixed",
          "left:-9999px",
          "top:0",
          "visibility:hidden",
          "height:auto",
          "min-height:0",
          "max-height:none",
          "transition:none",
          `width:${rect.width}px`,
        ].join(";");
        if (chiefChat) {
          // The measuring clone lives outside the scoped coordinator layout.
          const style = getComputedStyle(ta);
          clone.style.font = style.font;
          clone.style.padding = style.padding;
        }
        document.body.appendChild(clone);
        const h = clone.scrollHeight;
        document.body.removeChild(clone);
        return Math.max(Math.min(h, 160), MIN_TEXTAREA_HEIGHT);
      })();
      const current = ta.getBoundingClientRect().height;
      if (Math.abs(target - current) < 0.5) return; // height unchanged
      // Disable transition during the write so the resize is instant.
      ta.style.transition = "none";
      ta.style.height = `${target}px`;
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      ta.offsetHeight; // force reflow
      ta.style.transition = "";
    }, [MIN_TEXTAREA_HEIGHT, chiefChat]);

    useEffect(() => {
      adjustHeight();
    }, [text, adjustHeight]);

    useEffect(() => {
      const input = textareaRef.current;
      if (!chiefChat || !input || typeof ResizeObserver === "undefined") return;
      let width = 0;
      const observer = new ResizeObserver(([entry]) => {
        if (width === entry.contentRect.width) return;
        width = entry.contentRect.width;
        if (width && input.value) adjustHeight();
      });
      observer.observe(input);
      return () => observer.disconnect();
    }, [chiefChat, adjustHeight]);

    const { polish: handlePolish, polishing } = usePromptPolish({
      scope: composerKey,
      draft: text,
      agentId,
      model: managed ? null : resolveTurnModelRef(selectedModel, defaultModel),
      disabled: Boolean(!agentId || isStreaming || holdSend || disabled),
      apply: (next) => {
        userHasEditedRef.current = true;
        setText(next);
        textareaRef.current?.focus();
      },
    });
    const completion = usePromptCompletion({
      scope: JSON.stringify([composerKey, selectedModel, defaultModel]),
      draft: text,
      messages,
      agentId,
      disabled: Boolean(
        !agentId ||
          disabled ||
          isStreaming ||
          holdSend ||
          submittingKey === composerKey ||
          polishing ||
          recording ||
          transcribing ||
          slashMenuOpen ||
          mentionMenuOpen,
      ),
      apply: setComposerText,
    });
    const compactDisabled = Boolean(
      contextControl?.blocked ||
        isStreaming ||
        holdSend ||
        disabled ||
        polishing ||
        uploading ||
        submittingKey === composerKey,
    );

    const canSend = Boolean(
      (text.trim() || attachments.length > 0) &&
        !disabled &&
        !pendingUpload &&
        submittingKey !== composerKey,
    );
    const showDrop = dragOver || nativeDropActive;

    return (
      <div
        ref={shellRef}
        id={handoff ? "octop-handoff-file-drop" : "octop-chat-file-drop"}
        data-file-drop-target=""
        data-octop-chat-drop="1"
        className={cx(styles.chatInput, showDrop && styles.dropActive)}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {contextControl && (
          <ContextNotice
            progress={contextControl.progress}
            error={contextControl.error}
            max={contextMaxTokens}
            onCompact={contextControl.compact}
            disabled={compactDisabled}
          />
        )}
        {leading ? (
          <div className={styles.composerLeading}>
            {typeof leading === "function" ? leading(submitMessage) : leading}
          </div>
        ) : null}
        <div
          data-tour-target={handoff ? undefined : "chat-composer"}
          className={styles.inputWrapper}
        >
          {showDrop && (
            <div className={styles.dropOverlay} data-testid="chat-drop-overlay">
              {t("upload.dropHint", "Drop files or a folder to upload")}
            </div>
          )}
          {onRemoveQueued && onReclaimQueued && (
            <ChatQueuedMessages
              items={queuedItems}
              onRemove={onRemoveQueued}
              onReclaim={handleReclaimQueued}
              onSteer={onSteerQueued}
            />
          )}
          {chiefChat && !handoff && <TransferHint items={attachments} />}
          <ChatInputPreviewBar
            attachments={attachments}
            uploading={uploading}
            selectedConnectors={selectedConnectors}
            selectedModel={
              !workspaceModel && (managed || !availableModels?.length)
                ? selectedModel
                : null
            }
            availableModels={availableModels}
            availableConnectors={availableConnectors}
            availableKnowledgeBases={availableKnowledgeBases}
            onRemoveAttachment={removeAttachment}
            onConnectorsChange={onConnectorsChange}
            selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
            onKnowledgeBaseIdsChange={onKnowledgeBaseIdsChange}
            onModelChange={lockThreadSettings ? undefined : onModelChange}
          />

          <div className={styles.inputRow} style={{ position: "relative" }}>
            <textarea
              {...completion.inputProps}
              ref={textareaRef}
              className={styles.textarea}
              value={text}
              onChange={(e) => {
                userHasEditedRef.current = true;
                handleTextChange(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              aria-label={
                botName
                  ? t("botClient.messageTo", { name: botName })
                  : undefined
              }
              placeholder={
                handoff?.placeholder ??
                (isStreaming || holdSend
                  ? t(
                      "chat.steer.placeholder",
                      "Keep typing to queue a mid-turn steer…",
                    )
                  : botName
                  ? t("botClient.messageTo", { name: botName })
                  : isCoordinationChat
                  ? t("chat.publishTask.handoffPlaceholder")
                  : t("chatWelcome.inputPlaceholder", "Message Octop..."))
              }
              rows={1}
              disabled={disabled}
              enterKeyHint={isMobile ? "enter" : undefined}
            />
            <ComposerTypingEffect />
            {/*
            Slash badge (plan §14.5): octop's HarnessProcessor handles slash
            commands server-side. The composer doesn't intercept them — it
            just surfaces a small inline pill so the user sees they're
            issuing a command, not a regular message.
          */}
            {!handoff && isSlashCommandText(text) && (
              <span
                data-testid="slash-badge"
                style={{
                  position: "absolute",
                  top: 6,
                  right: 8,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 8px",
                  background: "var(--fn-color-brand-bg)",
                  color: "var(--fn-color-brand)",
                  border: "1px solid var(--fn-color-brand)",
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  lineHeight: "16px",
                  pointerEvents: "none",
                  userSelect: "none",
                  letterSpacing: 0.2,
                }}
              >
                /<span style={{ fontWeight: 500 }}>slash</span>
              </span>
            )}
          </div>

          {completion.preview}
          {mentionMenuOpen && (
            <MentionPickerMenu
              items={mentionItems}
              query={mentionQuery}
              agents={mentionAgents}
              subagents={availableSubagents}
              filesLoading={filesLoading}
              filesError={filesError}
              filesTruncated={filesTruncated}
              activeIndex={mentionMenuIndex}
              onSelect={handleMentionSelect}
              onHover={setMentionMenuIndex}
            />
          )}

          {/* Slash command inline menu */}
          {slashMenuOpen && slashMenuFlat.length > 0 && (
            <div className={styles.slashMenu}>
              <SlashCommandMenu
                groups={slashMenuGroups}
                flatItems={slashMenuFlat}
                activeIndex={slashMenuIndex}
                disabled={isStreaming || disabled}
                variant="inline"
                itemsGridClassName={styles.slashMenuGrid}
                itemClassName={styles.slashMenuItem}
                activeClassName={styles.slashMenuItemActive}
                categoryClassName={styles.slashMenuCategory}
                labelClassName={styles.slashMenuLabel}
                cmdClassName={styles.slashMenuCmd}
                onSelect={handleSlashSelect}
                onHover={setSlashMenuIndex}
                footer={
                  <div className={styles.slashMenuHint}>
                    {t(
                      "slash.menuHint",
                      "↑↓ navigate · Enter confirm · Esc close",
                    )}
                  </div>
                }
              />
            </div>
          )}

          <ChatInputActionsRow
            chiefChat={chiefChat}
            handoffImages={handoff?.allowImages}
            workspaceModel={workspaceModel}
            isMobile={isMobile}
            isStreaming={isStreaming || holdSend}
            isTeam={isTeam}
            disabled={disabled}
            canSend={canSend}
            text={text}
            polishing={polishing}
            uploading={uploading}
            recording={recording}
            transcribing={transcribing}
            voiceHoldToTalk={realtimeVoice}
            onVoiceStart={() => void startVoice()}
            onVoiceStop={() => void stopVoice()}
            browserRecording={browserRecording}
            browserReplayBusy={browserReplayBusy}
            browserLastRecordingId={browserLastRecordingId}
            onStartBrowserRecording={onStartBrowserRecording}
            onStopBrowserRecording={onStopBrowserRecording}
            onReplayBrowserRecording={onReplayBrowserRecording}
            agentId={agentId}
            threadId={threadId}
            contextUsedTokens={contextUsedTokens}
            onCompact={contextControl?.compact}
            compactDisabled={compactDisabled}
            contextMaxTokens={contextMaxTokens}
            decisionSaved={decisionSaved}
            availableModels={availableModels}
            selectedModel={selectedModel}
            modelPreference={modelPreference}
            onModelChange={onModelChange}
            reasoningMode={reasoningMode}
            reasoningEffort={reasoningEffort}
            onReasoningChange={onReasoningChange}
            conversationMode={conversationMode}
            onConversationModeChange={onConversationModeChange}
            sessionModes={sessionModes}
            sessionMode={sessionMode}
            onSessionModeChange={onSessionModeChange}
            smartAvailable={smartAvailable}
            hitlPolicy={hitlPolicy}
            onHitlPolicyChange={onHitlPolicyChange}
            lockThreadSettings={lockThreadSettings}
            defaultModel={defaultModel}
            availableConnectors={availableConnectors}
            selectedConnectors={selectedConnectors}
            onConnectorsChange={onConnectorsChange}
            availableKnowledgeBases={availableKnowledgeBases}
            selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
            onKnowledgeBaseIdsChange={onKnowledgeBaseIdsChange}
            availableSkills={availableSkills}
            onInsertSkillCommand={insertSkillCommand}
            availableExperts={availableExperts.filter(
              (a) => a.agent_id !== agentId,
            )}
            onInsertExpertMention={insertExpertMention}
            availableSubagents={availableSubagents}
            onInsertSubagentMention={insertSubagentMention}
            slashPickerGroups={slashPickerGroups}
            slashMenuItems={slashMenuItems}
            onSlashShortcutSelect={handleSlashSelect}
            managed={managed}
            onFileSelect={handleFileSelect}
            onFolderSelect={handleFolderSelect}
            onNewChat={onNewChat}
            onPublishTask={
              onPublishTask ? () => onPublishTask(text) : undefined
            }
            onReference={
              chatHost?.openReference
                ? () =>
                    chatHost.openReference?.((reference) => {
                      setText((draft) =>
                        draft ? draft + "\n\n" + reference : reference,
                      );
                      textareaRef.current?.focus();
                    })
                : undefined
            }
            onPolish={() => void handlePolish()}
            onToggleVoice={() => toggleVoice()}
            onCancel={onCancel}
            onSubmit={() => void submitMessage()}
          />

          <input
            ref={fileInputRef}
            accept={handoff ? "image/png,image/jpeg,image/webp" : undefined}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={handleFileChange}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={handleFileChange}
          />
        </div>
        {!isMobile && (
          <p className={styles.aiDisclaimer}>{t("chatWelcome.aiDisclaimer")}</p>
        )}
      </div>
    );
  },
);

export default ChatInput;
