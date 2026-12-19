import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Button, Input, Modal, Typography } from "antd";
import { Target } from "lucide-react";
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
import {
  coordinationInstruction,
  useChatCoordination,
} from "./useChatCoordination";
import {
  PublishedTaskDetailDrawer,
  PublishedTaskMessagesBar,
} from "../components/PublishedTaskMessagesBar";

export interface ChatTaskPublishOptions {
  preserveComposer?: boolean;
  onCreated?: () => void;
}

interface UseChatPublishTaskParams {
  enabled: boolean;
  sourceKind: TaskMessageSourceKind;
  sourceId: string | null;
  activeAgentId?: string | null;
  personalAssistantId?: string | null;
  createSession?: () => { resolvedId: Promise<string> };
  onClearComposer?: () => void;
}

export function appendCreateTaskQuickCard<T extends { title: string }>(
  cards: T[],
  onOpenNewTask: (() => void) | undefined,
  title: string,
  description: string,
): T[] {
  if (!onOpenNewTask) return cards;
  const card = {
    title,
    description,
    prompt: "",
    color: "#fff1f0",
    icon_name: "list-todo",
    onAction: onOpenNewTask,
  } as unknown as T;
  const idx = Math.min(2, cards.length);
  return [...cards.slice(0, idx), card, ...cards.slice(idx)];
}

export function useChatPublishTask({
  enabled,
  sourceKind,
  sourceId,
  activeAgentId,
  personalAssistantId,
  createSession,
  onClearComposer,
}: UseChatPublishTaskParams) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const navigate = useNavigate();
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
  }, [sourceId, activeAgentId, sourceKind]);
  const [draft, setDraft] = useState<{
    goal: string;
    options?: ChatTaskPublishOptions;
  }>({ goal: "" });
  const [detailGroupId, setDetailGroupId] = useState<string | null>(null);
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
  const source = useRef({ kind: sourceKind, id: sourceId });
  source.current = { kind: sourceKind, id: sourceId };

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

  const { tryCoordinate, submit } = useChatCoordination({
    enabled: isCoordinationChat,
    sourceId,
    onAccepted: rememberLinkedTask,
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
        visibleItems.map(({ group_id, status, revoked, result_excerpt }) => [
          group_id,
          status,
          revoked,
          result_excerpt,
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
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshLinks();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [canPublish, sourceId, hasActiveTasks, refreshLinks]);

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
      if (!canPublish) return;
      if (isCoordinationChat && !options) {
        setExecution(defaultExecution);
        setAuthorized(false);
        setPersonalDraft(
          coordinationInstruction(draftText) ?? draftText.trim(),
        );
        return;
      }
      setDraft({ goal: draftText.trim(), options });
      setModalOpen(true);
    },
    [canPublish, isCoordinationChat],
  );

  const finishPublish = useCallback(() => {
    if (!draft.options?.preserveComposer) onClearComposer?.();
    draft.options?.onCreated?.();
  }, [draft.options, onClearComposer]);

  const resolveSource = useCallback(async () => {
    if (
      sourceId ||
      sourceKind !== "chat_thread" ||
      !createSession ||
      !activeAgentId
    )
      return sourceId;
    const id = await createSession().resolvedId;
    if (id)
      navigate(
        `/chat/${encodeURIComponent(activeAgentId)}/${encodeURIComponent(id)}`,
        { replace: true },
      );
    return id;
  }, [sourceId, sourceKind, createSession, activeAgentId, navigate]);

  const publishPersonal = async () => {
    if (!canSubmit || !personalDraft || submitting) return;
    setSubmitting(true);
    try {
      const target = await resolveSource();
      if (await submit(target, personalDraft.trim(), false, execution)) {
        setPersonalDraft(null);
        if (source.current.id === target || !source.current.id)
          onClearComposer?.();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleControlledCreated = useCallback(
    async ({ target_id }: { target_id: string; goal: string }) => {
      const targetSourceId = await resolveSource();
      if (targetSourceId) {
        try {
          const linked = await organizationMessagesApi.link({
            group_id: target_id,
            source_kind: sourceKind,
            source_id: targetSourceId,
            agent_id: activeAgentId ?? null,
          });
          rememberLinkedTask(linked);
        } catch {
          // Goal still exists on Board even if conversation link fails
        }
      }
      finishPublish();
      toast(
        t("chat.publishTask.publishedToast", "已发布任务并同步到看板"),
        "success",
      );
    },
    [
      activeAgentId,
      resolveSource,
      rememberLinkedTask,
      finishPublish,
      sourceKind,
      t,
      toast,
    ],
  );

  const hasLinkedTasks = canPublish && visibleItems.length > 0;
  const cards = hasLinkedTasks ? (
    <PublishedTaskMessagesBar
      items={visibleItems}
      loading={loading}
      onRefresh={() => void refreshLinks()}
      onOpenDetail={setDetailGroupId}
    />
  ) : null;

  const headerButton = canPublish ? (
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
        title={t("chat.publishTask.space", "小 O 任务空间")}
        open={isCoordinationChat && personalDraft !== null}
        onCancel={() => setPersonalDraft(null)}
        closable={!submitting}
        maskClosable={!submitting}
        keyboard={!submitting}
        destroyOnHidden
        footer={[
          <Button
            key="project"
            disabled={submitting}
            onClick={() => {
              setDraft({ goal: personalDraft?.trim() ?? "" });
              setPersonalDraft(null);
              setModalOpen(true);
            }}
          >
            {t("chat.publishTask.asProject", "发布项目任务")}
          </Button>,
          <Button
            key="publish"
            type="primary"
            loading={submitting}
            disabled={!canSubmit}
            onClick={() => void publishPersonal()}
          >
            {t("chat.publishTask.confirmPublish", "确认发布")}
          </Button>,
        ]}
      >
        <Typography.Paragraph type="secondary">
          {t(
            "chat.publishTask.personalHint",
            "仅使用下方文字。执行中可补充要求，完成后直接在这里和看板显示结果。",
          )}
        </Typography.Paragraph>
        <Input.TextArea
          value={personalDraft ?? ""}
          autoFocus
          allowClear
          disabled={submitting}
          placeholder={t("chat.publishTask.taskPrompt", "希望小 O 完成什么？")}
          onChange={(event) => {
            setAuthorized(false);
            setPersonalDraft(event.target.value);
          }}
          rows={5}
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
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        currentUserId={user?.id}
        users={overview?.users ?? []}
        availableRoles={overview?.available_roles ?? []}
        codeSources={overview?.code_sources ?? []}
        activeTeamId={activeTeamId}
        projects={projects}
        prefill={draft.goal ? { goal: draft.goal } : null}
        defaultControlled
        onControlledCreated={handleControlledCreated}
        onCreated={(res) => {
          finishPublish();
          if (res.group?.group_id) {
            navigate("/team-tasks/" + encodeURIComponent(res.group.group_id));
          }
        }}
        toast={toast}
      />
      <PublishedTaskDetailDrawer
        groupId={detailGroupId}
        overview={overview}
        loading={overviewLoading}
        onClose={() => {
          setDetailGroupId(null);
          void refreshLinks();
        }}
      />
    </>
  ) : null;

  return {
    canPublish,
    tryCoordinate,
    modalOpen: modalOpen || personalDraft !== null,
    openFromComposer: canPublish ? openFromComposer : undefined,
    headerButton,
    cards: isCoordinationChat ? null : cards,
    hasInlineTasks: isCoordinationChat && hasLinkedTasks,
    inlineResults: isCoordinationChat
      ? { taskResults: cards, taskResultsRevision }
      : {},
    taskResultsRevision,
    overlays,
  };
}
