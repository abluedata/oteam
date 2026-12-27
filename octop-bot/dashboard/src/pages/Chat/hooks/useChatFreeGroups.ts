import type { OctopAgent } from "../../../context/AgentContext";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  octopBotApi,
  type BotGroup,
  type WorkspaceBot,
} from "../../../api/modules/octopBot";
import { onToolEvent } from "./chatStore";

export interface ChatFreeGroupsState {
  loading: boolean;
  loaded: boolean;
  error: string;
  chiefId: string;
  bots: WorkspaceBot[];
  groups: BotGroup[];
  pinnedGroupIds: string[];
  refresh: () => Promise<void>;
  upsertGroup: (group: BotGroup) => void;
  removeGroup: (groupId: string) => Promise<void>;
}

/**
 * Loads personal AI free groups (`bot_groups` with `group_kind = 'chat'`)
 * and their eligible bot roster for the unified `/chat` workspace.
 */
export function useChatFreeGroups(
  enabled: boolean,
  refreshAgents: (options: { silent: boolean }) => Promise<void>,
  agents: OctopAgent[] = [],
): ChatFreeGroupsState {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [chiefId, setChiefId] = useState("");
  const [bots, setBots] = useState<WorkspaceBot[]>([]);
  const [pinnedGroupIds, setPinnedGroupIds] = useState<string[]>([]);
  const [groups, setGroups] = useState<BotGroup[]>([]);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const ws = await octopBotApi.workspace();
      if (!mountedRef.current || seq !== seqRef.current) return;
      setChiefId(ws.chief_id || "");
      setBots(ws.bots ?? []);
      setGroups(
        (ws.groups ?? []).filter((group) => group.group_kind !== "task"),
      );
      setPinnedGroupIds(
        (ws.pinned ?? [])
          .filter((key) => key.startsWith("group:"))
          .map((key) => key.slice(6)),
      );
      setError("");
      setLoaded(true);
    } catch (err) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : "加载 AI 群聊失败");
      setLoaded(true);
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [enabled]);

  useEffect(() => {
    mountedRef.current = true;
    if (enabled) {
      void refresh();
    }
    return () => {
      mountedRef.current = false;
    };
  }, [enabled, refresh]);

  const freeGroupAgentKey = useMemo(
    () =>
      agents
        .map(
          (a) => `${a.agent_id}:${a.state ?? ""}:${a.name}:${a.icon_url ?? ""}`,
        )
        .sort()
        .join(","),
    [agents],
  );
  const prevFreeGroupAgentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    if (prevFreeGroupAgentKeyRef.current === null) {
      prevFreeGroupAgentKeyRef.current = freeGroupAgentKey;
      return;
    }
    if (prevFreeGroupAgentKeyRef.current !== freeGroupAgentKey) {
      prevFreeGroupAgentKeyRef.current = freeGroupAgentKey;
      void refresh();
    }
  }, [enabled, freeGroupAgentKey, refresh]);

  useEffect(() => {
    if (!enabled) return;
    return onToolEvent(({ kind, toolName }) => {
      if (kind !== "toolDone") return;
      switch (toolName) {
        case "octop_bot_create":
        case "octop_bot_update":
        case "octop_bot_set_photo":
          // The roster refreshes when the agent list changes.
          void refreshAgents({ silent: true });
          break;
        case "octop_bot_delete":
          void refreshAgents({ silent: true });
          void refresh();
          break;
        case "octop_bot_create_group":
        case "octop_bot_update_group":
        case "octop_bot_sections":
          void refresh();
      }
    });
  }, [enabled, refresh, refreshAgents]);

  const upsertGroup = useCallback((group: BotGroup) => {
    setGroups((prev) => [
      ...prev.filter((item) => item.group_id !== group.group_id),
      group,
    ]);
  }, []);

  const removeGroup = useCallback(async (groupId: string) => {
    await octopBotApi.deleteGroup(groupId);
    setGroups((prev) => prev.filter((item) => item.group_id !== groupId));
  }, []);

  return {
    loading,
    loaded,
    error,
    chiefId,
    bots,
    groups,
    pinnedGroupIds,
    refresh,
    upsertGroup,
    removeGroup,
  };
}
