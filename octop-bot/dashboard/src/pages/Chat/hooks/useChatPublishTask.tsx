import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Button } from "antd";
import { Target } from "lucide-react";
import { message as antMessage } from "@/utils/antdMessage";
import { aiTeamApi, type AiTeamOverview } from "../../../api/modules/octopBot";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
  type TaskMessageSourceKind,
} from "../../../api/modules/organizationMessages";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { navAllowed } from "../../../utils/permissions";
import {
  readStoredActiveTeamId,
  resolvePreferredTeamId,
} from "../../OctopBot/aiTeamUtils";
import { NewTaskModal } from "../../OctopBot/modals/NewTaskModal";
import type { ToastFn } from "../../OctopBot/modals/modalHelpers";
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
  createSession,
  onClearComposer,
}: UseChatPublishTaskParams) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const canPublish = enabled && Boolean(user && navAllowed(user, "octop-bot"));

  const [items, setItems] = useState<LinkedTaskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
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

  const hasActiveTasks = items.some(
    (item) =>
      !item.revoked &&
      ["claimed", "accepted", "running", "waiting", "paused"].includes(
        item.status,
      ),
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
      setDraft({ goal: draftText.trim(), options });
      setModalOpen(true);
    },
    [canPublish],
  );

  const finishPublish = useCallback(() => {
    if (!draft.options?.preserveComposer) onClearComposer?.();
    draft.options?.onCreated?.();
  }, [draft.options, onClearComposer]);

  const handleControlledCreated = useCallback(
    async ({ target_id }: { target_id: string; goal: string }) => {
      let targetSourceId = sourceId;
      if (!targetSourceId && sourceKind === "chat_thread" && createSession) {
        const createdId = await createSession().resolvedId;
        if (createdId && activeAgentId) {
          targetSourceId = createdId;
          navigate(
            `/chat/${encodeURIComponent(activeAgentId)}/${encodeURIComponent(
              createdId,
            )}`,
            { replace: true },
          );
        }
      }
      if (targetSourceId) {
        try {
          const linked = await organizationMessagesApi.link({
            group_id: target_id,
            source_kind: sourceKind,
            source_id: targetSourceId,
            agent_id: activeAgentId ?? null,
          });
          setItems((prev) => [
            ...prev.filter((item) => item.group_id !== linked.group_id),
            linked,
          ]);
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
      createSession,
      navigate,
      finishPublish,
      sourceId,
      sourceKind,
      t,
      toast,
    ],
  );

  const handleTaskUpdated = useCallback((updated: LinkedTaskMessage) => {
    setItems((prev) =>
      prev.map((item) => (item.group_id === updated.group_id ? updated : item)),
    );
  }, []);

  const cards = canPublish ? (
    <PublishedTaskMessagesBar
      items={items}
      loading={loading}
      onRefresh={() => void refreshLinks()}
      onOpenDetail={setDetailGroupId}
      onTaskUpdated={handleTaskUpdated}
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
    rememberLinkedTask,
    modalOpen,
    openFromComposer: canPublish ? openFromComposer : undefined,
    headerButton,
    cards,
    overlays,
  };
}
