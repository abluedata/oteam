import { ChatHandoffs } from "../components/ChatHandoffs";
import { ExpertHandoffBrief } from "../components/ExpertHandoffBrief";
import type { ExpertContact } from "../components/ExpertConversationCard";
import { useConversationTasks } from "../components/ConversationTasks";
import { useTaskReturn } from "../components/taskReturn";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatNavigate } from "../ChatRouteContext";
import { Button, Input, Modal } from "antd";
import { LockKeyhole, Target } from "lucide-react";
import styles from "../components/PersonalExecutionOptions.module.less";
import { message as antMessage } from "@/utils/antdMessage";
import { aiTeamApi, type AiTeamOverview } from "../../../api/modules/octopBot";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
  type PersonalExecution,
  type TaskMessageSourceKind,
} from "../../../api/modules/organizationMessages";
import {
  PersonalExecutionOptions,
  defaultExecution,
  authorizedRunners,
} from "../components/PersonalExecutionOptions";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { navAllowed } from "../../../utils/permissions";
import {
  readStoredActiveTeamId,
  resolvePreferredTeamId,
} from "../../OctopBot/aiTeamUtils";
import { NewTaskModal } from "../../OctopBot/modals/NewTaskModal";
import type { ToastFn } from "../../OctopBot/modals/modalHelpers";
import { useChatCoordination } from "./useChatCoordination";
import { onSessionEvent, onToolEvent } from "./chatStore";
import { PublishedTaskDetailDrawer } from "../components/PublishedTaskMessagesBar";
import { isTaskMutationTool } from "../utils/dispatchProposal";

export interface ChatTaskPublishOptions {
  preserveComposer?: boolean;
  onCreated?: () => void;
}

interface UseChatPublishTaskParams {
  enabled: boolean;
  sourceKind: TaskMessageSourceKind;
  sourceId: string | null;
  latestMessageId?: string | null;
  activeAgentId?: string | null;
  personalAssistantId?: string | null;
  directView?: "chief" | ExpertContact;
  createSession?: () => { resolvedId: Promise<string> };
  onClearComposer?: () => void;
}

export function useChatPublishTask({
  enabled,
  sourceKind,
  sourceId,
  latestMessageId,
  activeAgentId,
  personalAssistantId,
  directView,
  createSession,
  onClearComposer,
}: UseChatPublishTaskParams) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const navigate = useChatNavigate();
  const canPublish = enabled && Boolean(user && navAllowed(user, "octop-bot"));
  const isCoordinationChat =
    canPublish &&
    sourceKind === "chat_thread" &&
    Boolean(personalAssistantId) &&
    activeAgentId === personalAssistantId;

  const [items, setItems] = useState<LinkedTaskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [personalDraft, setPersonalDraft] = useState<string | null>(null);
  const [execution, setExecution] =
    useState<PersonalExecution>(defaultExecution);
  const [authorized, setAuthorized] = useState(false);
  const canSubmit =
    Boolean(personalDraft?.trim()) &&
    (!authorizedRunners(execution).length || authorized);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    setPersonalDraft(null);
    setModalOpen(false);
  }, [sourceId, activeAgentId, sourceKind]);
  const [draft, setDraft] = useState<{
    prefill?: { goal: string };
    options?: ChatTaskPublishOptions;
  }>({});
  const { panel, setPanel, openDetail, returnGroup } = useTaskReturn(
    sourceId,
    sourceKind,
    activeAgentId,
  );
  const detailGroupId = panel.panel ?? null;
  const [overview, setOverview] = useState<AiTeamOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(() =>
    readStoredActiveTeamId(user?.id ?? null),
  );

  const toast: ToastFn = useCallback((text, tone = "info") => {
    if (tone === "error") antMessage.error(text);
    else if (tone === "warn") antMessage.warning(text);
    else if (tone === "success") antMessage.success(text);
    else antMessage.info(text);
  }, []);

  const requestVersion = useRef(0);
  const origin = useMemo(
    () => ({ kind: sourceKind, id: sourceId, agentId: activeAgentId, enabled }),
    [sourceKind, sourceId, activeAgentId, enabled],
  );
  const source = useRef(origin);
  source.current = origin;

  // Concurrent first handoffs and an unconfirmed retry belong to one thread.
  const resolveSource = useMemo(() => {
    let creating: Promise<string> | undefined;
    return async () => {
      if (
        origin.id ||
        origin.kind !== "chat_thread" ||
        !createSession ||
        !origin.agentId
      )
        return origin.id;
      creating ??= createSession().resolvedId;
      const id = await creating.catch(() => "");
      if (!id) creating = undefined;
      return id;
    };
  }, [origin, createSession]);

  const openNewSource = useCallback(
    (id: string) => {
      if (!origin.id && origin.agentId && origin === source.current) {
        navigate(
          `/chat/${encodeURIComponent(origin.agentId)}/${encodeURIComponent(
            id,
          )}`,
          { replace: true },
        );
      }
    },
    [origin, navigate],
  );

  const rememberLinkedTask = useCallback((linked: LinkedTaskMessage) => {
    if (
      source.current.kind !== linked.source_kind ||
      source.current.id !== linked.source_id
    )
      return;
    requestVersion.current += 1;
    setLoading(false);
    setItems((prev) => [
      ...prev.filter((item) => item.group_id !== linked.group_id),
      linked,
    ]);
  }, []);

  const { tryCoordinate, submit, confirmDispatchProposal } =
    useChatCoordination({
      enabled: isCoordinationChat,
      sourceId,
      latestMessageId,
      resolveSource,
      onConfigure: () => {
        setExecution(defaultExecution);
        setAuthorized(false);
        setPersonalDraft("");
      },
      onAccepted: (task) => {
        rememberLinkedTask(task);
        openNewSource(task.source_id);
      },
    });

  const refreshLinks = useCallback(async () => {
    const request = ++requestVersion.current;
    if (!canPublish || !sourceId) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await organizationMessagesApi.list(sourceKind, sourceId);
      if (
        request === requestVersion.current &&
        source.current.kind === sourceKind &&
        source.current.id === sourceId
      ) {
        setItems(res.items ?? []);
      }
    } catch {
      // Do not disturb regular messaging if message-links endpoint is unavailable
    } finally {
      if (request === requestVersion.current) setLoading(false);
    }
  }, [canPublish, sourceKind, sourceId]);

  useEffect(() => {
    void refreshLinks();
  }, [refreshLinks]);

  useEffect(() => {
    if (!isCoordinationChat || !sourceId) return;
    const offTool = onToolEvent(({ sessionId, toolName, kind }) => {
      if (
        sessionId === sourceId &&
        kind === "toolDone" &&
        isTaskMutationTool(toolName)
      ) {
        void refreshLinks();
      }
    });
    const offPush = onSessionEvent(({ sessionId, kind }) => {
      if (sessionId === sourceId && kind === "sessionsChanged")
        void refreshLinks();
    });
    return () => {
      offTool();
      offPush();
    };
  }, [isCoordinationChat, sourceId, refreshLinks]);

  useEffect(() => {
    if (!canPublish || !sourceId) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshLinks();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [canPublish, sourceId, refreshLinks]);

  // A failed/slow refresh must never leave another thread’s cards visible.
  const visibleItems = useMemo(
    () =>
      items.filter(
        (item) =>
          item.source_kind === sourceKind && item.source_id === sourceId,
      ),
    [items, sourceKind, sourceId],
  );
  const taskResultsRevision = useMemo(
    () =>
      JSON.stringify(
        visibleItems.map((item) => [
          item.group_id,
          item.status,
          item.revoked,
          item.archived_at,
          item.result_excerpt,
          item.execution_steps,
          item.requirements_version,
          item.question_text,
          item.question_expired,
          item.interruption,
          item.delivery_status,
        ]),
      ),
    [visibleItems],
  );
  const hasActiveTasks = visibleItems.some(
    (item) =>
      item.status === "stopping" ||
      item.status === "stop_unconfirmed" ||
      (!item.revoked &&
        ["accepted", "running", "waiting", "paused"].includes(item.status)),
  );

  useEffect(() => {
    if (!canPublish || !sourceId || !hasActiveTasks) return;
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === "visible") void refreshLinks();
      },
      isCoordinationChat ? 1500 : 4000,
    );
    return () => window.clearInterval(timer);
  }, [canPublish, sourceId, hasActiveTasks, isCoordinationChat, refreshLinks]);

  const ensureOverview = useCallback(async () => {
    if (!canPublish) return;
    setOverviewLoading(true);
    try {
      const teams = await aiTeamApi.myTeams();
      const tid = resolvePreferredTeamId(user?.id ?? null, teams);
      setActiveTeamId(tid);
      const data = await aiTeamApi.overview(undefined, tid);
      setOverview(data);
    } catch {
      // Keep modal usable with fallback roles
    } finally {
      setOverviewLoading(false);
    }
  }, [canPublish, user?.id]);

  useEffect(() => {
    if (modalOpen || detailGroupId) {
      void ensureOverview();
    }
  }, [modalOpen, detailGroupId, ensureOverview]);

  const openFromComposer = useCallback(
    (draftText = "", options?: ChatTaskPublishOptions) => {
      if (!isCoordinationChat) return;
      const goal = draftText.trim();
      setDraft({ prefill: goal ? { goal } : undefined, options });
      setModalOpen(true);
    },
    [isCoordinationChat],
  );

  const finishPublish = useCallback(() => {
    if (!draft.options?.preserveComposer) onClearComposer?.();
    draft.options?.onCreated?.();
  }, [draft.options, onClearComposer]);

  const publishPersonal = async () => {
    if (!canSubmit || !personalDraft || submitting) return;
    setSubmitting(true);
    try {
      if (
        (await submit(personalDraft.trim(), false, execution)) &&
        source.current === origin
      ) {
        setPersonalDraft(null);
        onClearComposer?.();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const chatPublication = {
    async source() {
      const id = await resolveSource().catch(() => null);
      if (!id || !activeAgentId || origin !== source.current) {
        throw new Error(
          t(
            "chat.publishTask.sourceUnavailable",
            "无法确认原对话，任务未发布。请刷新对话后重试。",
          ),
        );
      }
      return {
        source_id: id,
        agent_id: activeAgentId,
        ...(latestMessageId ? { source_message_id: latestMessageId } : {}),
      };
    },
    async created({ source_id }: { source_id: string }, targetId?: string) {
      if (source.current === origin) finishPublish();
      openNewSource(source_id);
      // Creation already persisted the link. Only retry the read, never create a second task.
      for (let attempt = 0; targetId && attempt < 2; attempt++) {
        const page = await organizationMessagesApi
          .list("chat_thread", source_id)
          .catch(() => null);
        const item = page?.items.find((task) => task.group_id === targetId);
        if (!item) continue;
        rememberLinkedTask(item);
        toast(
          t("chat.publishTask.publishedToast", "已发布任务并同步到看板"),
          "success",
        );
        requestAnimationFrame(() => {
          document
            .querySelector(
              '[data-testid="published-task-card-' + item.group_id + '"]',
            )
            ?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        });
        return;
      }
      toast(
        t(
          "chat.publishTask.refreshFailed",
          "任务已创建，暂时无法显示原对话卡片。请刷新对话或前往看板查看，无需重复发布。",
        ),
        "warn",
      );
    },
  };

  const board = useConversationTasks(
    canPublish &&
      typeof directView === "object" &&
      activeAgentId &&
      !isCoordinationChat &&
      sourceId &&
      sourceKind === "chat_thread"
      ? { ...directView, id: activeAgentId, threadId: sourceId }
      : null,
    user?.id,
    openDetail,
  );
  const chief = directView === "chief" && isCoordinationChat;
  const assignmentBrief =
    canPublish &&
    typeof directView === "object" &&
    directView.assignment &&
    activeAgentId &&
    sourceId ? (
      <ExpertHandoffBrief
        conversation={board.selected}
        expertId={activeAgentId}
        threadId={sourceId}
        onOpenDetail={openDetail}
      />
    ) : undefined;
  const threadCards = useMemo(
    () =>
      directView
        ? visibleItems.filter(
            (item) =>
              !item.personal_chat ||
              (chief && !item.revoked && item.agent_id === activeAgentId),
          )
        : visibleItems,
    [visibleItems, directView, chief, activeAgentId],
  );
  const hasLinkedTasks = canPublish && threadCards.length > 0;
  const renderLinkedTasks = useCallback(
    (slotItems: LinkedTaskMessage[], inline = false) => (
      <ChatHandoffs
        chief={chief}
        items={slotItems}
        loading={loading}
        inline={inline}
        panel={panel}
        onRefresh={() => void refreshLinks()}
        onOpenDetail={openDetail}
        onOpenThread={
          panel.panel ? () => setPanel({ result: false }) : undefined
        }
      />
    ),
    [chief, loading, refreshLinks, panel, openDetail, setPanel],
  );
  const selectedTask = [...visibleItems, ...board.items].find(
    (item) => item.group_id === detailGroupId,
  );
  const cards = hasLinkedTasks ? renderLinkedTasks(threadCards, false) : null;

  const headerButton = isCoordinationChat ? (
    <Button
      size="small"
      icon={<Target size={14} />}
      onClick={() => openFromComposer("")}
    >
      {t("chat.publishTask.shortcut", "发布任务")}
    </Button>
  ) : null;

  const projects = [
    ...new Set(
      (overview?.tasks ?? [])
        .map((task) => task.project_id)
        .filter((pid): pid is string => Boolean(pid)),
    ),
  ];

  const overlays = canPublish ? (
    <>
      <Modal
        title={t("chat.publishTask.handoff", "给小o 派活")}
        centered
        classNames={{
          content: styles.dialog,
          body: styles.body,
          footer: styles.footer,
        }}
        open={isCoordinationChat && personalDraft !== null}
        onCancel={() => setPersonalDraft(null)}
        closable={!submitting}
        maskClosable={!submitting}
        keyboard={!submitting}
        destroyOnHidden
        footer={[
          <Button
            key="delegate"
            type="primary"
            loading={submitting}
            disabled={!canSubmit}
            onClick={() => void publishPersonal()}
          >
            {t("chat.publishTask.confirmHandoff", "确认派活")}
          </Button>,
        ]}
      >
        <p className={styles.privacy}>
          <LockKeyhole size={14} aria-hidden />
          {t(
            "chat.publishTask.personalHint",
            "仅自己可见。小o会在这里回报结果，也可在看板的「小o 任务」中查看。",
          )}
        </p>
        <Input.TextArea
          value={personalDraft ?? ""}
          autoFocus
          allowClear
          disabled={submitting}
          placeholder={t("chat.publishTask.taskPrompt", "希望小o 完成什么？")}
          onChange={(event) => {
            setAuthorized(false);
            setPersonalDraft(event.target.value);
          }}
          aria-label={t("chat.publishTask.taskPrompt", "希望小o 完成什么？")}
          rows={4}
          maxLength={4000}
          showCount
        />
        <PersonalExecutionOptions
          value={execution}
          disabled={submitting}
          authorized={authorized}
          onAuthorize={setAuthorized}
          onChange={(next) => {
            setAuthorized(false);
            setExecution(next);
          }}
        />
      </Modal>
      <NewTaskModal
        open={isCoordinationChat && modalOpen}
        onClose={() => setModalOpen(false)}
        currentUserId={user?.id}
        users={overview?.users ?? []}
        availableRoles={overview?.available_roles ?? []}
        codeSources={overview?.code_sources ?? []}
        activeTeamId={activeTeamId}
        projects={projects}
        prefill={draft.prefill}
        defaultControlled
        chatPublication={chatPublication}
        toast={toast}
      />
      <PublishedTaskDetailDrawer
        groupId={selectedTask?.group_id ?? null}
        task={selectedTask}
        showResult={panel.result}
        onResultChange={(result) => setPanel({ ...panel, result })}
        focusStepId={panel.step}
        overview={overview}
        loading={overviewLoading}
        onClose={() => {
          setPanel({ result: false });
          void refreshLinks();
          void board.refresh();
        }}
      />
    </>
  ) : null;

  return {
    canPublish,
    isCoordinationChat,
    tryCoordinate,
    modalOpen: modalOpen || personalDraft !== null,
    openFromComposer: isCoordinationChat ? openFromComposer : undefined,
    headerButton,
    assignmentTitle: board.selected?.root.title,
    handoff: { openDetail, refreshLinks, rememberLinkedTask },
    expertBoard: board.inbox ? board : undefined,
    taskBoard: selectedTask ? null : board.lane,
    cards: isCoordinationChat ? null : cards,
    detailOpen: canPublish && Boolean(selectedTask),
    expertDetailOpen: !!(board.lane && selectedTask?.personal_chat),
    hasInlineTasks: isCoordinationChat && hasLinkedTasks,
    inlineResults: {
      assignmentBrief,
      ...(hasLinkedTasks
        ? {
            linkedTasks: threadCards,
            returnGroup,
            renderLinkedTasks,
            taskResultsRevision,
          }
        : {}),
      ...(isCoordinationChat
        ? {
            onConfirmDispatchProposal: confirmDispatchProposal,
            dispatchSourceId: sourceId,
          }
        : {}),
    },
    taskResultsRevision,
    overlays,
  };
}
