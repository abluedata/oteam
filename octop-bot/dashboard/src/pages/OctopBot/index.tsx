import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Drawer, Dropdown, Spin, type MenuProps } from "antd";
import {
  Search,
  ArrowDown,
  Bot,
  Cloud,
  Ellipsis,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Plus,
  Settings2,
  Users,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import {
  octopBotApi,
  type AiTeamExperience,
  type AiTeamRequirement,
  type AiTeamTaskSummary,
  type BotGroup,
  type BotLayout,
  type BotSection,
  type BotWorkspace,
  type WorkspaceBot,
} from "../../api/modules/octopBot";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import { BOT_GUIDE, botGuideSeenKey } from "../../utils/botClientRoute";
import { pickPreferredSession, toSession } from "../Chat/hooks/useSessions";
import { useAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  accountDisplayName,
  accountInitials,
} from "../Chat/utils/accountDisplayName";
import { ProfileAvatar } from "../Admin/Users/ProfileAvatar";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useListPanelCollapsed } from "../../hooks/useListPanelCollapsed";
import ForbiddenPage from "../../components/ForbiddenPage";
import { apiErrorMessage } from "../../utils/apiError";
import { navAllowed, normalizeRoutePath } from "../../utils/permissions";
import { isBotOnlyDesktop } from "../../utils/desktopBridge";
import { BOT_SETTINGS } from "../../utils/botClientRoute";
import { BotCharacter, octopCharacter, GroupCharacter } from "./BotCharacter";
import { useBotMotion } from "./useBotMotion";
import AppearanceModal, {
  AppearancePicker,
  saveAppearance,
  type AppearanceChoice,
} from "./AppearancePicker";
import { ExpertCreateDrawer } from "../Chat/components/ChatNavDrawers";
import BotQuickCreate from "./BotQuickCreate";
import * as chatStore from "../Chat/hooks/chatStore";
import ManagedDrawer from "../Experts/components/ManagedDrawer";
import BotChat from "./BotChat";
import { GroupForm, canInviteBot } from "./GroupForms";
import GroupRoom from "./GroupRoom";
import RetainedFolders from "./RetainedFolders";
import SectionEditor, {
  moveEntries,
  type SectionAction,
} from "./SectionEditor";
import sectionStyles from "./sections.module.less";
import { useDirectoryContextMenu } from "./useDirectoryContextMenu";
import SectionHeader from "./SectionHeader";
import DirectorySearch from "./DirectorySearch";
import AiTeamWorkspace, { type WorkspaceNavView } from "./AiTeamWorkspace";
import directory from "./directory.module.less";
import styles from "./index.module.less";

type Item = { key: string; name: string; bot?: WorkspaceBot; group?: BotGroup };
const BASE = "/octop-bot";
const urlFor = (item: Item) =>
  item.bot
    ? BASE + "/bots/" + encodeURIComponent(item.bot.agent_id)
    : BASE + "/groups/" + encodeURIComponent(item.group!.group_id);

function navForPath(pathname: string): WorkspaceNavView {
  const norm = normalizeRoutePath(pathname);
  if (norm === "/octop-bot/experiences" || norm === "/octop-bot/team-dialogue") {
    return "exp";
  }
  return "tasks";
}

export default function OctopBotPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { agentId, threadId, groupId } = useParams();
  const [navTab, setNavTab] = useState<WorkspaceNavView>(() =>
    navForPath(location.pathname),
  );
  const standalone = isBotOnlyDesktop();
  const motion = useBotMotion(threadId);
  const [newLook, setNewLook] = useState<AppearanceChoice | null>(null);
  const [retryLook, setRetryLook] = useState<{
    id: string;
    choice: AppearanceChoice;
  } | null>(null);
  const { agents, refresh: refreshAgents } = useAgent();
  const user = useCurrentUser();
  const mobile = useIsMobile();
  const [workspace, setWorkspace] = useState<BotWorkspace | null>(null);
  const [error, setError] = useState("");
  const [showList, setShowList] = useState(false);
  const { collapsed, toggle } = useListPanelCollapsed(
    "octop.bot.directory.collapsed",
  );
  const compactDirectory = standalone && !mobile && collapsed;
  const directoryMenu = useDirectoryContextMenu(
    workspace?.revision,
    location.pathname,
    showList,
  );
  const [dragging, setDragging] = useState(false);
  const revealSection = useRef<string>();
  const sectionNodes = useRef(new Map<string, HTMLElement>());
  const [searchOpen, setSearchOpen] = useState(false);
  const [aiTeamSearchData, setAiTeamSearchData] = useState<{
    tasks: AiTeamTaskSummary[];
    requirements?: AiTeamRequirement[];
    experiences: AiTeamExperience[];
  }>({ tasks: [], requirements: [], experiences: [] });
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const rememberPreview = useCallback((key: string, value: string) => {
    const preview = value.replace(/\s+/g, " ").trim().slice(0, 160);
    if (preview)
      setPreviews((prev) =>
        prev[key] === preview ? prev : { ...prev, [key]: preview },
      );
  }, []);
  useEffect(() => {
    if (!standalone || !agentId || !threadId) return;
    const update = () => {
      const { messages, isStreaming } = chatStore.getSnapshot(threadId);
      if (isStreaming) return;
      const last = messages
        .slice()
        .reverse()
        .find(
          (m) =>
            (m.role === "user" || m.role === "assistant") && m.content.trim(),
        );
      if (last) rememberPreview("bot:" + agentId, last.content);
    };
    update();
    return chatStore.subscribe(threadId, update);
  }, [standalone, agentId, threadId, rememberPreview]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (
          event.isComposing ||
          document.querySelector("[data-section-editor]") ||
          event.repeat ||
          (event.target instanceof Element &&
            event.target.closest('[aria-modal="true"]') &&
            !searchOpen &&
            !showList)
        )
          return;
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [searchOpen, showList]);
  const [dialog, setDialog] = useState<
    "bot" | "managed" | "group" | "editGroup" | "section" | "retained" | null
  >(null);
  useEffect(() => {
    if (dialog || !revealSection.current) return;
    const name = revealSection.current;
    revealSection.current = undefined;
    sectionNodes.current.get(name)?.scrollIntoView?.({ block: "nearest" });
  }, [dialog, workspace?.revision]);
  const [sectionAction, setSectionAction] = useState<SectionAction>({
    kind: "create",
  });
  const [createIn, setCreateIn] = useState<string>();
  const [groupSeed, setGroupSeed] = useState<{
    name: string;
    memberIds: string[];
  }>();
  const [layoutError, setLayoutError] = useState("");
  const failedLayout = useRef<BotLayout>();
  const layoutBusy = useRef(false);
  const [layoutSaving, setLayoutSaving] = useState(false);
  const contactRequest = useRef(0);
  const version = useRef(0);
  const mounted = useRef(true);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    try {
      const next = await octopBotApi.workspace();
      if (mounted.current && current === version.current) {
        setWorkspace((prev) =>
          prev && prev.revision > (next.revision ?? 0)
            ? {
                ...next,
                pinned: prev.pinned,
                sections: prev.sections,
                revision: prev.revision,
              }
            : next,
        );
        setError("");
      }
    } catch (e) {
      if (mounted.current && current === version.current)
        setError(apiErrorMessage(e, t("octopBot.failed"), t));
    }
  }, [t]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const unsub = chatStore.onStreamEvent((event) => {
      if (event.kind === "streamEnd") void refresh();
    });
    const focus = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", focus);
    return () => {
      mounted.current = false;
      unsub();
      document.removeEventListener("visibilitychange", focus);
    };
  }, [refresh]);
  const close = useCallback(() => {
    setDialog(null);
    setGroupSeed(undefined);
    setCreateIn(undefined);
  }, []);
  const openCreation = (
    kind: "bot" | "managed" | "group",
    section?: string,
    seed?: { name: string; memberIds: string[] },
  ) => {
    setShowList(false);
    setCreateIn(section);
    setGroupSeed(seed);
    setNewLook(null);
    setDialog(kind);
  };
  const jump = (path: string) => {
    contactRequest.current++;
    setShowList(false);
    navigate(path);
  };
  const onBotCreated = async (id: string) => {
    close();
    const choice = newLook ?? { kind: "reset" as const };
    let failure = "";
    try {
      await saveAppearance(id, choice);
    } catch (e) {
      failure = apiErrorMessage(e, t("octopBot.failed"), t);
    }
    setNewLook(null);
    await placeCreated("bot:" + id);
    void refreshAgents({ silent: true, force: true });
    await refresh();
    jump(BASE + "/bots/" + encodeURIComponent(id));
    if (failure) {
      setError(failure);
      setRetryLook({ id, choice });
    }
  };
  const onGroupSaved = async (group: BotGroup) => {
    close();
    if (dialog === "group") await placeCreated("group:" + group.group_id);
    setWorkspace((prev) =>
      prev
        ? {
            ...prev,
            groups: [
              ...prev.groups.filter((g) => g.group_id !== group.group_id),
              group,
            ],
          }
        : prev,
    );
    jump(BASE + "/groups/" + encodeURIComponent(group.group_id));
  };
  const setLayout = async (
    layout: Pick<BotLayout, "sections" | "pinned">,
    revision = workspace?.revision ?? 0,
  ) => {
    if (layoutBusy.current) return false;
    layoutBusy.current = true;
    setLayoutSaving(true);
    setLayoutError("");
    failedLayout.current = undefined;
    try {
      const saved = await octopBotApi.saveLayout({ ...layout, revision });
      if (mounted.current)
        setWorkspace((prev) =>
          prev && saved.revision >= (prev.revision ?? 0)
            ? { ...prev, ...saved }
            : prev,
        );
      return true;
    } catch (e) {
      if (mounted.current) {
        const conflict =
          e instanceof Error && /Request failed: 409\b/.test(e.message);
        if (conflict) {
          await refresh();
          setLayoutError(t("octopBot.sectionUI.conflict"));
        } else {
          failedLayout.current = { ...layout, revision };
          setLayoutError(apiErrorMessage(e, t("octopBot.failed"), t));
        }
      }
      return false;
    } finally {
      layoutBusy.current = false;
      if (mounted.current) setLayoutSaving(false);
    }
  };
  const editSection = (action: SectionAction) => {
    setLayoutError("");
    failedLayout.current = undefined;
    setSectionAction(action);
    setDialog("section");
  };
  const placeCreated = async (key: string) => {
    if (!createIn || !workspace) return;
    if (!workspace.sections.some((s) => s.name === createIn)) {
      setLayoutError(t("octopBot.sectionUI.missing"));
      return;
    }
    await setLayout({
      pinned: workspace.pinned,
      sections: moveEntries(workspace.sections, [key], createIn),
    });
  };
  const shortcut = location.state?.botShortcut;
  useEffect(() => {
    if (!workspace || !shortcut || (!agentId && !groupId && workspace.chief_id))
      return;
    const target = agentId ?? workspace.chief_id ?? workspace.bots[0]?.agent_id;
    if (shortcut === "newChat" && target) {
      setSearchOpen(false);
      setShowList(false);
      navigate(BASE + "/bots/" + encodeURIComponent(target), {
        replace: true,
        state: { newChat: true },
      });
    } else {
      navigate(location.pathname, { replace: true, state: null });
      setSearchOpen(shortcut === "search");
    }
  }, [shortcut, workspace, agentId, groupId, navigate, location.pathname]);
  // Sync URL params / route path -> active workspace view
  useEffect(() => {
    const norm = normalizeRoutePath(location.pathname);
    if (
      norm === "/octop-bot/experiences" ||
      norm === "/octop-bot/team-dialogue"
    ) {
      setNavTab("exp");
    } else if (norm === "/octop-bot" || groupId) {
      setNavTab("tasks");
    }
  }, [groupId, location.pathname]);

  // Clear focused single-Bot chat session when not in standalone bot chat to prevent idle WS leak
  useEffect(() => {
    const norm = normalizeRoutePath(location.pathname);
    const inBotChat = standalone && (Boolean(agentId) || norm === "/octop-bot/bots");
    if (!inBotChat) {
      chatStore.setFocusedChatSession?.(null);
    }
  }, [standalone, agentId, location.pathname]);

  const normPath = normalizeRoutePath(location.pathname);
  if (!standalone) {
    if (agentId) {
      const target = threadId
        ? `/chat/${encodeURIComponent(agentId)}/${encodeURIComponent(threadId)}`
        : `/chat/${encodeURIComponent(agentId)}`;
      return <Navigate replace to={target} state={location.state} />;
    }
    if (normPath === "/octop-bot/my-ai" || normPath === "/octop-bot/bots") {
      return <Navigate replace to="/chat" state={location.state} />;
    }
  }

  if (!workspace)
    return (
      <div className={styles.center}>
        {error ? (
          <Alert
            type="error"
            message={error}
            action={
              <Button onClick={() => void refresh()}>
                {t("octopBot.retry")}
              </Button>
            }
          />
        ) : (
          <Spin />
        )}
      </div>
    );
  if (!agentId && !groupId && workspace.chief_id) {
    if (
      standalone &&
      user &&
      !location.state?.prefillInput &&
      !shortcut &&
      workspace.bots.length === 1 &&
      !workspace.groups.length &&
      !localStorage.getItem(botGuideSeenKey(user.id))
    ) {
      return <Navigate replace to={BOT_GUIDE} />;
    }
    // Preserve draft handoff from BotGettingStarted into chief BotChat
    if (location.state?.prefillInput) {
      return (
        <Navigate
          replace
          state={location.state}
          to={
            standalone
              ? BASE + "/bots/" + encodeURIComponent(workspace.chief_id)
              : "/chat/" + encodeURIComponent(workspace.chief_id)
          }
        />
      );
    }
  }
  const { bots, groups, sections, pinned } = workspace;
  const selectedBot = bots.find((bot) => bot.agent_id === agentId);
  const selectedGroup = groups.find((group) => group.group_id === groupId);
  if (groupId && user) {
    const allowedForGroup = selectedGroup
      ? navAllowed(user, "chat")
      : navAllowed(user, "octop-bot");
    if (!allowedForGroup) {
      return <ForbiddenPage />;
    }
  }
  if (!standalone && groupId && selectedGroup) {
    return (
      <Navigate
        replace
        to={`/chat/groups/${encodeURIComponent(selectedGroup.group_id)}`}
      />
    );
  }
  const all: Item[] = [
    ...bots.map((bot) => ({ key: "bot:" + bot.agent_id, name: bot.name, bot })),
    ...groups.map((group) => ({
      key: "group:" + group.group_id,
      name: group.name,
      group,
    })),
  ];
  const byKey = new Map(all.map((it) => [it.key, it]));
  const assigned = new Map(
    sections.flatMap((s) => s.items.map((id) => [id, s.name] as const)),
  );
  const collapsedPortraits = (items: Item[]) => {
    const ids = new Set(
      items.flatMap((it) =>
        it.bot ? [it.bot.agent_id] : it.group?.member_ids ?? [],
      ),
    );
    return [...ids].slice(0, 3).flatMap((id) => {
      const it = byKey.get("bot:" + id);
      return it ? [<span key={id}>{portrait(it, 17)}</span>] : [];
    });
  };
  const picked = groupId ? "group:" + groupId : "bot:" + agentId;
  const moveItem = (key: string, destination?: number, reveal = false) => {
    if (layoutSaving || !byKey.has(key) || key === "bot:" + workspace.chief_id)
      return;
    const target =
      destination === undefined ? undefined : sections[destination]?.name;
    if (
      assigned.get(key) === target &&
      !(reveal && destination !== undefined && sections[destination].collapsed)
    )
      return;
    const next = moveEntries(sections, [key], target);
    if (reveal && destination !== undefined)
      next[destination] = { ...next[destination], collapsed: false };
    void setLayout({ pinned, sections: next });
  };
  const dragType = "application/x-octop-bot-sidebar-item";
  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(dragType)) e.preventDefault();
  };
  const onDrop = (e: React.DragEvent, index?: number) => {
    const key = e.dataTransfer.getData(dragType);
    if (key) {
      e.preventDefault();
      setDragging(false);
      moveItem(key, index, true);
    }
  };
  const activity = new Map(agents.map((a) => [a.agent_id, a]));
  const countUnread = (it: Item) =>
    it.bot ? activity.get(it.bot.agent_id)?.unread_count ?? 0 : 0;
  const recent = (it: Item) =>
    it.bot ? activity.get(it.bot.agent_id)?.last_active ?? 0 : 0;
  const ordered = (items: Item[]) =>
    items.sort(
      (a, b) =>
        Number(pinned.includes(b.key)) - Number(pinned.includes(a.key)) ||
        recent(b) - recent(a),
    );
  const previewFor = (item: Item) => {
    if (previews[item.key]) return previews[item.key];
    if (item.bot?.is_main) return t("botDirectory.coordinator");
    if (item.bot)
      return (
        item.bot.description?.trim() ||
        activity.get(item.bot.agent_id)?.welcome_message?.trim() ||
        t("botDirectory.teammate")
      );
    return (
      item.group?.member_ids
        .flatMap((id) => bots.find((b) => b.agent_id === id)?.name ?? [])
        .join(" · ") ?? ""
    );
  };
  const portrait = (item: Item, size: number) =>
    item.bot ? (
      <BotCharacter
        bot={item.bot}
        state={item.bot.agent_id === agentId ? motion : "idle"}
        size={size}
      />
    ) : (
      <GroupCharacter
        members={item.group!.member_ids.flatMap((id) =>
          bots.filter((b) => b.agent_id === id),
        )}
        size={size}
      />
    );
  const pickContact = (item: Item) => {
    const request = ++contactRequest.current;
    setSearchOpen(false);
    setShowList(false);
    if (
      (item.bot && item.bot.agent_id === agentId && threadId) ||
      (item.group && item.group.group_id === groupId)
    )
      return;
    if (item.bot && agentId === item.bot.agent_id && !threadId) {
      void octopThreadsApi
        .list(agentId)
        .then((rows) => {
          const recent = pickPreferredSession(rows.map(toSession));
          if (recent && mounted.current && request === contactRequest.current)
            jump(urlFor(item) + "/" + encodeURIComponent(recent.threadId));
        })
        .catch((e) => {
          if (mounted.current && request === contactRequest.current)
            setError(apiErrorMessage(e, t("octopBot.failed"), t));
        });
      return;
    }
    jump(urlFor(item));
  };
  const chiefKey = "bot:" + workspace.chief_id;
  const backgroundMenu: MenuProps = {
    items: [
      { key: "create", label: t("octopBot.newSection") },
      {
        key: "bulk",
        label: t("octopBot.sectionUI.moveMany"),
        disabled: !sections.length || !all.some((it) => it.key !== chiefKey),
      },
    ],
    onClick: ({ key }) =>
      editSection({ kind: key === "bulk" ? "move" : "create" }),
  };
  const renderItem = (item: Item) => {
    const chief = item.key === chiefKey;
    const isPinned = pinned.includes(item.key);
    const menu: MenuProps = {
      items: [
        { key: "create", label: t("octopBot.newSection") },
        { key: "pin", label: t(isPinned ? "octopBot.unpin" : "octopBot.pin") },
        {
          key: "move",
          label: t("octopBot.move"),
          children: [
            {
              key: "none",
              label: t("octopBot.ungrouped"),
              disabled: !assigned.has(item.key),
            },
            ...sections.map((section, i) => ({
              key: "s" + i,
              label: section.name,
              disabled: assigned.get(item.key) === section.name,
            })),
          ],
        },
        {
          key: "bulk",
          label: t("octopBot.sectionUI.moveMany"),
          disabled: !sections.length,
        },
      ],
      onClick: ({ key }) => {
        if (key === "create") {
          editSection({ kind: "create", entry: item.key });
          return;
        }
        if (key === "bulk") {
          editSection({ kind: "move" });
          return;
        }
        if (key === "pin") {
          void setLayout({
            sections,
            pinned: isPinned
              ? pinned.filter((id) => id !== item.key)
              : [...pinned, item.key],
          });
          return;
        }
        moveItem(item.key, key === "none" ? undefined : Number(key.slice(1)));
      },
    };
    return (
      <div
        key={item.key}
        data-directory-item
        {...(layoutSaving
          ? {}
          : directoryMenu.events(chief ? backgroundMenu : menu))}
        className={
          standalone
            ? directory.contact + " " + sectionStyles.contactActions
            : styles.item
        }
        data-selected={picked === item.key}
        data-chief={chief}
        draggable={!chief && !layoutSaving}
        onDragEnd={() => setDragging(false)}
        onDragStart={(e) => {
          setDragging(true);
          e.dataTransfer.setData(dragType, item.key);
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <button
          className={standalone ? directory.contactButton : styles.itemMain}
          type="button"
          onClick={() => (standalone ? pickContact(item) : jump(urlFor(item)))}
          aria-label={standalone ? item.name : undefined}
          title={compactDirectory ? item.name : undefined}
          aria-current={picked === item.key ? "page" : undefined}
        >
          {portrait(
            item,
            compactDirectory
              ? chief
                ? 39
                : 33
              : chief
              ? standalone
                ? 58
                : 37
              : standalone
              ? 35
              : 29,
          )}
          {standalone ? (
            <span className={directory.contactText}>
              <strong>{item.name}</strong>
              <small>
                {chief ? t("botDirectory.chiefRole") : previewFor(item)}
              </small>
            </span>
          ) : (
            <span>{item.name}</span>
          )}
          {countUnread(item) > 0 && (
            <b className={styles.unread}>{countUnread(item)}</b>
          )}
          {isPinned && !chief && !compactDirectory && <Pin size={12} />}
        </button>
        {!chief && !compactDirectory && (
          <Dropdown
            trigger={["click"]}
            menu={menu}
            {...directoryMenu.overflowProps(item.key)}
          >
            <Button
              type="text"
              size="small"
              disabled={layoutSaving}
              icon={<Ellipsis size={15} />}
              aria-label={t("octopBot.itemActions", { name: item.name })}
            />
          </Dropdown>
        )}
      </div>
    );
  };
  const renderSection = (
    name: string,
    items: Item[],
    options?: { section: BotSection; index: number },
  ) =>
    (items.length > 0 || (options && !compactDirectory)) && (
      <section
        className={styles.section}
        data-section-name={options?.section.name}
        aria-label={compactDirectory ? name : undefined}
        ref={(node) => {
          if (!options) return;
          if (node) sectionNodes.current.set(name, node);
          else sectionNodes.current.delete(name);
        }}
        key={options ? "section:" + name : "default:" + name}
        onDragOver={onDragOver}
        onDrop={(e) => onDrop(e, options?.index)}
      >
        {compactDirectory ? null : options ? (
          <SectionHeader
            section={options.section}
            count={items.length}
            unread={items.reduce((n, it) => n + countUnread(it), 0)}
            first={options.index === 0}
            last={options.index === sections.length - 1}
            disabled={layoutSaving}
            menuEvents={directoryMenu.events}
            overflow={directoryMenu.overflowProps("section:" + name)}
            portraits={
              standalone && options.section.collapsed
                ? collapsedPortraits(items)
                : undefined
            }
            onManage={() => editSection({ kind: "edit", name })}
            onNewBot={
              navAllowed(user, "experts")
                ? () => openCreation("bot", name)
                : undefined
            }
            onNewGroup={() => openCreation("group", name)}
            onStartGroup={
              items.some((it) => it.bot && canInviteBot(it.bot))
                ? () =>
                    openCreation("group", name, {
                      name,
                      memberIds: items.flatMap((it) =>
                        it.bot && canInviteBot(it.bot) ? [it.bot.agent_id] : [],
                      ),
                    })
                : undefined
            }
            onEdit={(patch) =>
              void setLayout({
                pinned,
                sections: sections.map((s, i) =>
                  i === options.index ? { ...s, ...patch } : s,
                ),
              })
            }
            onRename={() =>
              editSection({ kind: "edit", name, focusName: true })
            }
            onMove={(direction) => {
              const next = [...sections];
              const dest = options.index + direction;
              [next[options.index], next[dest]] = [
                next[dest],
                next[options.index],
              ];
              void setLayout({ pinned, sections: next });
            }}
            onRemove={() =>
              void setLayout({
                pinned,
                sections: sections.filter((_, i) => i !== options.index),
              })
            }
          />
        ) : standalone ? (
          <h3 className={directory.contactHeading}>
            <span>{name}</span>
            <span>{items.length}</span>
          </h3>
        ) : (
          <h3>{name}</h3>
        )}
        {(compactDirectory || !options?.section.collapsed) &&
          ordered(items).map(renderItem)}
        {options && !options.section.collapsed && items.length === 0 && (
          <Button
            type="text"
            size="small"
            className={sectionStyles.empty}
            disabled={layoutSaving}
            onClick={() => editSection({ kind: "edit", name })}
          >
            {t("octopBot.sectionUI.addEntries")}
          </Button>
        )}
      </section>
    );
  const layoutAlert = layoutError && dialog !== "section" && (
    <Alert
      type="error"
      message={layoutError}
      showIcon
      closable
      onClose={() => setLayoutError("")}
      action={
        failedLayout.current && (
          <Button
            size="small"
            disabled={layoutSaving}
            onClick={() => {
              const failed = failedLayout.current;
              if (failed && failed.revision === (workspace.revision ?? 0))
                void setLayout(failed, failed.revision);
              else {
                failedLayout.current = undefined;
                setLayoutError(t("octopBot.sectionUI.conflict"));
              }
            }}
          >
            {t("octopBot.retry")}
          </Button>
        )
      }
    />
  );
  const toggleLabel = t(
    compactDirectory ? "botDirectory.expand" : "botDirectory.collapse",
  );
  const unreadTarget = compactDirectory
    ? all.find((item) => item.key !== picked && countUnread(item) > 0)
    : undefined;
  const sidebar = (
    <nav
      className={standalone ? directory.directory : styles.nav}
      data-collapsed={compactDirectory || undefined}
      aria-label={t("nav.octopBot")}
    >
      <div className={standalone ? directory.navHeader : styles.navHeader}>
        {standalone ? (
          <BotCharacter
            look={{ ...octopCharacter, source: "character" }}
            size={23}
            badges={false}
          />
        ) : (
          <Bot size={19} />
        )}
        <strong>{t("nav.octopBot")}</strong>
        {unreadTarget && (
          <button
            type="button"
            className={directory.unreadJump}
            title={t("chat.unreadMessages") + " · " + unreadTarget.name}
            aria-label={t("chat.unreadMessages") + " · " + unreadTarget.name}
            onClick={() => pickContact(unreadTarget)}
          >
            <ArrowDown size={15} />
          </button>
        )}
        {standalone && (
          <button
            className={directory.directoryToggle}
            type="button"
            title={toggleLabel}
            aria-label={toggleLabel}
            aria-expanded={!compactDirectory}
            aria-controls="octop-bot-contacts"
            onClick={mobile ? () => setShowList(false) : toggle}
          >
            {compactDirectory ? (
              <PanelLeftOpen size={16} />
            ) : (
              <PanelLeftClose size={16} />
            )}
          </button>
        )}
        {standalone && (
          <Button
            type="text"
            className={directory.iconButton}
            title={t("botDirectory.find") + " (Ctrl / ⌘ K)"}
            aria-label={t("botDirectory.find")}
            icon={<Search size={16} />}
            onClick={() => setSearchOpen(true)}
          />
        )}
        <Dropdown
          trigger={["click"]}
          {...directoryMenu.overflowProps("add")}
          menu={{
            items: [
              ...(standalone
                ? [
                    {
                      key: "newChat",
                      label: t("chatWelcome.newChat"),
                      disabled: !selectedBot && !workspace.chief_id,
                    },
                  ]
                : []),
              ...(navAllowed(user, "experts")
                ? [
                    { key: "bot", label: t("octopBot.newBot") },
                    ...(!standalone
                      ? [{ key: "managed", label: t("octopBot.newManaged") }]
                      : []),
                  ]
                : []),
              { key: "group", label: t("octopBot.newGroup") },
            ],
            onClick: ({ key }) => {
              if (key === "newChat") {
                setShowList(false);
                navigate(
                  BASE +
                    "/bots/" +
                    encodeURIComponent(
                      selectedBot?.agent_id ?? workspace.chief_id!,
                    ),
                  { state: { newChat: true } },
                );
              } else {
                openCreation(key as "bot" | "managed" | "group");
              }
            },
          }}
        >
          <Button
            type="text"
            size="small"
            className={standalone ? directory.iconButton : undefined}
            aria-label={t("octopBot.add")}
            title={t("octopBot.add")}
            icon={<Plus size={17} />}
          />
        </Dropdown>
      </div>
      <div
        className={standalone ? directory.contacts : styles.railList}
        id="octop-bot-contacts"
        role="group"
        aria-label={t("botDirectory.teamTab")}
        tabIndex={0}
        {...(layoutSaving ? {} : directoryMenu.events(backgroundMenu, true))}
        {...(layoutSaving ? {} : directoryMenu.touchBackground(backgroundMenu))}
      >
        {all.filter((it) => it.key === chiefKey).map(renderItem)}
        {dragging && sections.length > 0 && (
          <div
            className={sectionStyles.drop}
            onDragOver={onDragOver}
            onDrop={(e) => onDrop(e)}
          >
            {t("octopBot.sectionUI.dropUngrouped")}
          </div>
        )}
        {!compactDirectory && (!mobile || showList) && layoutAlert}

        {standalone ? (
          <>
            {renderSection(
              t("octopBot.pinned"),
              all.filter(
                (it) =>
                  it.key !== chiefKey &&
                  pinned.includes(it.key) &&
                  !assigned.has(it.key),
              ),
            )}
            {renderSection(
              t("octopBot.groups"),
              all.filter(
                (it) =>
                  it.group && !pinned.includes(it.key) && !assigned.has(it.key),
              ),
            )}
            {renderSection(
              t("botDirectory.people"),
              all.filter(
                (it) =>
                  it.bot &&
                  it.key !== chiefKey &&
                  !pinned.includes(it.key) &&
                  !assigned.has(it.key),
              ),
            )}
            {!compactDirectory &&
              all.length === 1 &&
              navAllowed(user, "experts") && (
                <Button
                  className={directory.firstMember}
                  type="dashed"
                  block
                  icon={<Plus size={15} />}
                  onClick={() => {
                    openCreation("bot");
                  }}
                >
                  {t("botDirectory.addFirst")}
                </Button>
              )}
          </>
        ) : (
          <>
            {renderSection(
              t("octopBot.bots"),
              all.filter(
                (it) => it.bot && it.key !== chiefKey && !assigned.has(it.key),
              ),
            )}
            {renderSection(
              t("octopBot.groups"),
              all.filter((it) => it.group && !assigned.has(it.key)),
            )}
          </>
        )}
        {sections.map((s, index) =>
          renderSection(
            s.name,
            s.items.flatMap((key) => {
              const item = byKey.get(key);
              return item && key !== chiefKey ? [item] : [];
            }),
            { section: s, index },
          ),
        )}
      </div>
      {standalone ? (
        <div
          className={
            compactDirectory ? directory.railFooter : sectionStyles.footer
          }
        >
          <Button
            type="text"
            className={directory.settings}
            aria-label={t("botClient.settings")}
            title={t("botClient.settings")}
            icon={
              compactDirectory ? (
                user?.avatar_url || user?.avatar_icon ? (
                  <ProfileAvatar
                    className={directory.accountAvatar}
                    url={user.avatar_url}
                    icon={user.avatar_icon}
                  />
                ) : (
                  <span className={directory.accountAvatar}>
                    {accountInitials(accountDisplayName(user))}
                  </span>
                )
              ) : (
                <Settings2 size={16} />
              )
            }
            onClick={() =>
              navigate(BOT_SETTINGS, { state: { from: location.pathname } })
            }
          >
            {!compactDirectory && t("botClient.settings")}
          </Button>
          <Button
            type="text"
            icon={<Cloud size={16} />}
            aria-label={t("botCloud.title")}
            title={t("botCloud.title")}
            className={sectionStyles.cloud}
            onClick={() =>
              navigate("/octop-bot/cloud", {
                state: { from: location.pathname },
              })
            }
          />
        </div>
      ) : (
        <>
          <Button
            type="text"
            className={styles.newGroup}
            onClick={() => setDialog("retained")}
          >
            {t("octopBot.retainedFolders")}
          </Button>
          <Button
            type="text"
            className={styles.newGroup}
            icon={<Users size={15} />}
            onClick={() => setDialog("group")}
          >
            {t("octopBot.newGroup")}
          </Button>
        </>
      )}
    </nav>
  );
  const listButton = mobile ? () => setShowList(true) : undefined;
  const selectedItem = all.find((it) => it.key === picked);
  const title =
    standalone && selectedItem ? (
      <>
        {portrait(selectedItem, 22)}
        <strong>{selectedItem.name}</strong>
      </>
    ) : (
      <div className={styles.title}>
        {mobile && (
          <Button
            type="text"
            aria-label={t("octopBot.switchChat")}
            icon={<Menu size={18} />}
            onClick={() => setShowList(true)}
          />
        )}
        {selectedGroup ? (
          <GroupCharacter
            members={selectedGroup.member_ids.flatMap((id) =>
              bots.filter((b) => b.agent_id === id),
            )}
            size={33}
          />
        ) : (
          <BotCharacter bot={selectedBot} state={motion} size={34} />
        )}
        <div>
          <h2>{selectedGroup?.name ?? selectedBot?.name}</h2>
          {selectedGroup ? (
            <small>
              {t("octopBot.memberCount", {
                count: selectedGroup.member_ids.length,
              })}
            </small>
          ) : !standalone && selectedBot?.description ? (
            <small>{selectedBot.description}</small>
          ) : null}
        </div>
      </div>
    );
  const activeBot =
    selectedBot ??
    bots.find((b) => b.agent_id === workspace.chief_id) ??
    bots[0] ??
    null;

  const handleChangeNav = (next: WorkspaceNavView) => {
    setNavTab(next);
    if (next === "exp") {
      navigate(BASE + "/experiences", { replace: true });
    } else {
      navigate(BASE, { replace: true });
    }
  };

  const inStandalonePersonalView =
    standalone &&
    (normPath === "/octop-bot/bots" ||
      Boolean(agentId) ||
      Boolean(selectedGroup) ||
      (normPath === "/octop-bot" &&
        !groupId &&
        Boolean(user && !navAllowed(user, "octop-bot") && navAllowed(user, "chat"))));

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        position: "relative",
      }}
    >
      {inStandalonePersonalView ? (
        <div
          className={directory.shell}
          style={{ width: "100%", height: "100%", minHeight: 0 }}
        >
          {((mobile && !showList) || compactDirectory) && layoutAlert}
          {!mobile && sidebar}
          <main
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
            }}
          >
            {selectedGroup ? (
              <GroupRoom
                key={selectedGroup.group_id}
                group={selectedGroup}
                bots={bots}
                title={title}
                onOpenList={listButton}
                onOpenSettings={() => setDialog("editGroup")}
                onMember={(id) =>
                  jump(BASE + "/bots/" + encodeURIComponent(id))
                }
                onPreview={rememberPreview}
              />
            ) : activeBot ? (
              <BotChat
                bot={activeBot}
                motion={motion}
                roster={bots}
                threadId={threadId}
                title={title}
                onOpenList={listButton}
                inGroup={groups.some((g) =>
                  g.member_ids.includes(activeBot.agent_id),
                )}
                onChanged={() => void refresh()}
              />
            ) : null}
          </main>
        </div>
      ) : (
        <AiTeamWorkspace
          activeNav={navTab}
          onChangeNav={handleChangeNav}
          onOpenChat={() => navigate(standalone ? BASE + "/bots" : "/chat")}
          urlGroupId={selectedGroup ? undefined : groupId}
          onSelectTaskUrl={(gid) => {
            setNavTab("tasks");
            navigate(BASE + "/groups/" + encodeURIComponent(gid), {
              replace: true,
            });
          }}
          bots={bots}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenCreateBot={() => setDialog("bot")}
          onOpenCreateManaged={() => setDialog("managed")}
          onOpenBotSettings={() =>
            navigate(standalone ? BOT_SETTINGS : "/admin/models", {
              state: { from: location.pathname },
            })
          }
          onRefreshNativeWorkspace={() => void refresh()}
          onSyncSearchItems={setAiTeamSearchData}
        />
      )}
      {mobile && standalone && (
        <Drawer
          open={showList}
          title={null}
          closable={false}
          placement="left"
          width={244}
          onClose={() => setShowList(false)}
          styles={{ body: { padding: 0 } }}
        >
          {sidebar}
        </Drawer>
      )}
      {directoryMenu.popup}
      {searchOpen && (
        <DirectorySearch
          allowHistory={!user || navAllowed(user, "chat")}
          items={[
            ...(!user || navAllowed(user, "octop-bot")
              ? aiTeamSearchData.tasks.map((tk) => ({
                  key: "task:" + tk.group_id,
                  name: tk.name,
                  preview: `团队任务 · ${tk.owner_name} · 第 ${
                    tk.current_version || 1
                  } 版`,
                  keywords: [
                    tk.project_id,
                    tk.pipeline_stage,
                    tk.owner_name,
                    tk.creator_name || "",
                  ].join(" "),
                  portrait: (
                    <span
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 8,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "var(--fn-color-brand-light, #eef2ff)",
                        color: "var(--fn-color-brand, #4f46e5)",
                        fontWeight: 700,
                        fontSize: 12,
                      }}
                    >
                      任
                    </span>
                  ),
                }))
              : []),
            ...(!user || navAllowed(user, "octop-bot-exp")
              ? [
                  ...(aiTeamSearchData.requirements ?? []).map((req) => ({
                    key: "req:" + req.req_id,
                    name: req.title,
                    preview: `团队要求 · ${req.confirmed_by_name} · ${req.statement}`,
                    keywords: [
                      req.project_id,
                      req.confirmed_by_name,
                      req.statement,
                    ].join(" "),
                    portrait: (
                      <span
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 8,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "var(--fn-bg-success-light, #ecfdf5)",
                          color: "var(--fn-color-success, #10b981)",
                          fontWeight: 700,
                          fontSize: 12,
                        }}
                      >
                        规
                      </span>
                    ),
                  })),
                  ...aiTeamSearchData.experiences.map((exp) => ({
                    key: "exp:" + exp.exp_id,
                    name: exp.title,
                    preview: `总结的经验 · ${
                      exp.action_steps || exp.applicable_when
                    }`,
                    keywords: [
                      exp.project_id,
                      exp.status,
                      exp.action_steps,
                    ].join(" "),
                    portrait: (
                      <span
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 8,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "var(--fn-bg-warning-light, #fffbeb)",
                          color: "var(--fn-color-warning-text, #d97706)",
                          fontWeight: 700,
                          fontSize: 12,
                        }}
                      >
                        经
                      </span>
                    ),
                  })),
                ]
              : []),
            ...(!user || navAllowed(user, "chat")
              ? all.map((it) => ({
                  key: it.key,
                  name: it.name,
                  preview: previewFor(it),
                  keywords: [
                    assigned.get(it.key),
                    it.bot
                      ? [it.bot.agent_id, it.bot.description].join(" ")
                      : it.group?.member_ids
                          .map((id) => activity.get(id)?.name ?? id)
                          .join(" "),
                  ].join(" "),
                  portrait: portrait(it, 30),
                }))
              : []),
          ]}
          onClose={() => setSearchOpen(false)}
          onThread={(hit) => {
            if (user && !navAllowed(user, "chat")) return;
            setSearchOpen(false);
            jump(
              (standalone ? BASE + "/bots/" : "/chat/") +
                encodeURIComponent(hit.agent_id) +
                "/" +
                encodeURIComponent(hit.thread_id),
            );
          }}
          onPick={(key) => {
            if (key.startsWith("task:")) {
              if (user && !navAllowed(user, "octop-bot")) return;
              const gid = key.slice(5);
              setSearchOpen(false);
              setNavTab("tasks");
              navigate(BASE + "/groups/" + encodeURIComponent(gid), {
                replace: true,
              });
              return;
            }
            if (key.startsWith("exp:") || key.startsWith("req:")) {
              if (user && !navAllowed(user, "octop-bot-exp")) return;
              setSearchOpen(false);
              setNavTab("exp");
              navigate(BASE + "/experiences", { replace: true });
              return;
            }
            if (user && !navAllowed(user, "chat")) return;
            const item = all.find((it) => it.key === key);
            if (!item) return;
            if (!standalone) {
              setSearchOpen(false);
              if (item.bot) {
                navigate("/chat/" + encodeURIComponent(item.bot.agent_id));
              } else if (item.group) {
                navigate(
                  "/chat/groups/" + encodeURIComponent(item.group.group_id),
                );
              }
              return;
            }
            pickContact(item);
          }}
        />
      )}
      {(dialog === "group" || (dialog === "editGroup" && selectedGroup)) && (
        <GroupForm
          bots={bots}
          chiefId={workspace.chief_id}
          seed={dialog === "group" ? groupSeed : undefined}
          group={dialog === "editGroup" ? selectedGroup : undefined}
          onClose={close}
          onSaved={onGroupSaved}
        />
      )}
      {dialog === "bot" && standalone && (
        <BotQuickCreate
          choice={newLook}
          onChoose={setNewLook}
          onClose={close}
          onCreated={onBotCreated}
        />
      )}
      {dialog === "bot" && !standalone && (
        <ExpertCreateDrawer
          open
          onClose={close}
          onCreated={onBotCreated}
          avatarEditor={
            <AppearancePicker value={newLook} onChange={setNewLook} />
          }
        />
      )}
      {dialog === "managed" && (
        <ManagedDrawer
          open
          onClose={close}
          onCreated={onBotCreated}
          avatarEditor={
            <AppearancePicker value={newLook} onChange={setNewLook} />
          }
        />
      )}
      {retryLook && selectedBot?.agent_id === retryLook.id && (
        <AppearanceModal
          bot={selectedBot}
          initial={retryLook.choice}
          onClose={() => setRetryLook(null)}
          onSaved={() => {
            setRetryLook(null);
            void refresh();
          }}
        />
      )}
      {dialog === "retained" && <RetainedFolders onClose={close} />}
      {dialog === "section" && (
        <SectionEditor
          action={sectionAction}
          sections={sections}
          contacts={all
            .filter((it) => it.key !== chiefKey)
            .map((it) => ({
              key: it.key,
              name: it.name,
              detail: it.bot
                ? it.bot.description?.trim() || it.bot.agent_id
                : t("octopBot.sectionUI.groupChat"),
              avatar: portrait(it, 26),
            }))}
          saving={layoutSaving}
          error={layoutError}
          onSave={async (next, reveal) => {
            const saved = await setLayout({ sections: next, pinned });
            if (saved) revealSection.current = reveal;
            return saved;
          }}
          onClose={() => {
            setLayoutError("");
            failedLayout.current = undefined;
            close();
          }}
        />
      )}
    </div>
  );
}
