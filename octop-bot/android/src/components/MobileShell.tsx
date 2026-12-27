import chatStyles from "./PhoneChat.module.less";
import {
  Suspense,
  lazy,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ArrowLeft,
  Bell,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock3,
  Ellipsis,
  FolderOpen,
  LayoutGrid,
  ListChecks,
  LogOut,
  MessageCircle,
  MessageSquareText,
  MonitorSmartphone,
  Moon,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RemoteApi, Target } from "@dashboard/api/modules/remote/types";
import type { RemoteSpace } from "../api/accountClient";
import type { MobileV1Api } from "../api/mobileV1Api";
import { bindAndroidBackButton, tapHaptic } from "../native/capacitorBridge";
import { MobilePublishTaskSheet } from "./MobilePublishTaskSheet";
import { MobileRepoGrantsCard } from "./MobileRepoGrantsCard";
import { MobileSessionsTab } from "./MobileSessionsTab";
import { MobileWorkspacesTab } from "./MobileWorkspacesTab";
import styles from "./MobileShell.module.less";

const RunDetail = lazy(() =>
  import("@dashboard/pages/Remote/RunDetail").then((m) => ({
    default: m.RunDetail,
  })),
);

export type MobileTab = "messages" | "sessions" | "workspaces" | "board";
type MessageFilter = "all" | "team_task" | "group" | "thread" | "assistant";
type BoardFilter = "pending" | "active" | "all";

interface MobileShellProps {
  identity: string;
  deviceName: string;
  accountLabel?: string;
  serverHost: string;
  connectionPath?: string;
  online: boolean;
  demoMode: boolean;
  dark: boolean;
  spaces?: RemoteSpace[];
  activeSpaceId?: string;
  targets: Target[];
  api?: RemoteApi;
  v1Api?: MobileV1Api;
  onSelectSpace?: (spaceId: string) => void;
  onDenied: (target: Target) => void;
  onToggleDark: () => void;
  onReconnect: () => void;
  onOpenPairing: () => void;
  onForgetDevice: () => void;
}

const TERMINAL_STATUSES = new Set([
  "stopped",
  "stopping",
  "stop_unconfirmed",
  "paused",
  "failed",
  "completed",
]);

function hasActivePending(target: Target): boolean {
  return Boolean(target.pending_count && !TERMINAL_STATUSES.has(target.status));
}

function targetAvatarTone(type: Target["target_type"]): string {
  if (type === "team_task") return "indigo";
  if (type === "group") return "sky";
  return "violet";
}

export function MobileShell({
  identity,
  deviceName,
  accountLabel,
  serverHost,
  connectionPath,
  online,
  demoMode,
  dark,
  spaces = [],
  activeSpaceId,
  targets,
  api,
  v1Api,
  onSelectSpace,
  onDenied,
  onToggleDark,
  onReconnect,
  onOpenPairing,
  onForgetDevice,
}: MobileShellProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<MobileTab>("messages");
  const [msgFilter, setMsgFilter] = useState<MessageFilter>("all");
  const [boardFilter, setBoardFilter] = useState<BoardFilter>("pending");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [spaceSheetOpen, setSpaceSheetOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [selected, setSelected] = useState<Target | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const [wsJumpId, setWsJumpId] = useState<string | null>(null);
  const [sessionWsFilter, setSessionWsFilter] = useState<string | null>(null);
  const [subDetailOpen, setSubDetailOpen] = useState(false);

  const totalPending = useMemo(
    () =>
      targets.reduce(
        (sum, item) =>
          sum + (hasActivePending(item) ? item.pending_count || 0 : 0),
        0,
      ),
    [targets],
  );

  const deferredSearch = useDeferredValue(searchQuery);
  const query = deferredSearch.trim().toLowerCase();
  const filteredTargets = useMemo(() => {
    if (!query) return targets;
    return targets.filter((item) =>
      `${item.title} ${item.target_id} ${item.status}`
        .toLowerCase()
        .includes(query),
    );
  }, [targets, query]);

  const messageItems = useMemo(() => {
    if (tab === "sessions" && !v1Api)
      return filteredTargets.filter((item) => item.target_type === "thread");
    if (msgFilter === "all") return filteredTargets;
    return filteredTargets.filter((item) => item.target_type === msgFilter);
  }, [filteredTargets, msgFilter, tab, v1Api]);

  const boardTargets = useMemo(() => {
    const base = filteredTargets.filter(
      (item) => item.target_type === "team_task",
    );
    if (boardFilter === "pending") return base.filter(hasActivePending);
    if (boardFilter === "active")
      return base.filter((item) => !TERMINAL_STATUSES.has(item.status));
    return base;
  }, [filteredTargets, boardFilter]);

  const pendingTaskCount = useMemo(
    () =>
      targets.filter(
        (item) => item.target_type === "team_task" && hasActivePending(item),
      ).length,
    [targets],
  );
  const activeTaskCount = useMemo(
    () =>
      targets.filter(
        (item) =>
          item.target_type === "team_task" &&
          !TERMINAL_STATUSES.has(item.status),
      ).length,
    [targets],
  );
  const allTaskCount = useMemo(
    () => targets.filter((item) => item.target_type === "team_task").length,
    [targets],
  );

  const groupedBoard = useMemo(() => {
    const waiting = boardTargets.filter(hasActivePending);
    const running = boardTargets.filter(
      (item) => !hasActivePending(item) && !TERMINAL_STATUSES.has(item.status),
    );
    const ended = boardTargets.filter((item) =>
      TERMINAL_STATUSES.has(item.status),
    );
    return [
      { key: "waiting", label: "待我审批", items: waiting },
      { key: "running", label: "进行中", items: running },
      { key: "ended", label: "已结束", items: ended },
    ].filter((group) => group.items.length > 0);
  }, [boardTargets]);

  useEffect(() => {
    return bindAndroidBackButton(() => {
      if (publishOpen) {
        setPublishOpen(false);
        return true;
      }
      if (spaceSheetOpen) {
        setSpaceSheetOpen(false);
        return true;
      }
      if (moreOpen) {
        setMoreOpen(false);
        return true;
      }
      const liveSelected =
        selected &&
        targets.find(
          (item) =>
            item.target_id === selected.target_id &&
            item.target_type === selected.target_type,
        );
      if (liveSelected) {
        const chat =
          liveSelected.target_type === "thread" ||
          liveSelected.target_type === "assistant";
        setSelected(null);
        return true;
      }
      if (searchOpen) {
        setSearchOpen(false);
        setSearchQuery("");
        return true;
      }
      if (tab !== "messages") {
        setTab("messages");
        return true;
      }
      return false;
    });
  }, [publishOpen, spaceSheetOpen, moreOpen, selected, searchOpen, tab]);

  function switchTab(next: MobileTab) {
    if (next !== tab) tapHaptic();
    setTab(next);
  }

  function openTarget(target: Target) {
    tapHaptic();
    setSelected(target);
  }

  function toggleGroup(key: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const tabTitle: Record<MobileTab, string> = {
    messages: "消息",
    sessions: "会话",
    workspaces: "工作区",
    board: "看板",
  };

  const activeSpace =
    spaces.find((s) => s.space_id === activeSpaceId) ?? spaces[0];
  const statusText = demoMode
    ? "本地预览 · v1.0"
    : online
    ? activeSpace
      ? `${activeSpace.name} · 已连接`
      : connectionPath === "relay"
      ? "中继已连接"
      : "桌面端已连接"
    : "重连中…";

  const liveSelected =
    selected &&
    targets.find(
      (item) =>
        item.target_id === selected.target_id &&
        item.target_type === selected.target_type,
    );
  if (liveSelected) {
    const chat =
      liveSelected.target_type === "thread" ||
      liveSelected.target_type === "assistant";
    return (
      <div className={styles.detailShell} data-testid="mobile-target-detail">
        <header className={styles.detailHeader}>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="返回列表"
            onClick={() => setSelected(null)}
          >
            <ArrowLeft size={20} />
          </button>
          <div className={styles.detailTitleBox}>
            <strong>{liveSelected.title || liveSelected.target_id}</strong>
            <span className={styles.connectionLine} data-online={online}>
              {statusText} ·{" "}
              {t("remote.kind." + liveSelected.target_type, {
                defaultValue: liveSelected.target_type,
              })}
            </span>
          </div>
        </header>
        <div
          className={
            chat ? styles.detailBody + " " + chatStyles.chat : styles.detailBody
          }
        >
          <Suspense
            fallback={<div className={styles.loadingPane}>加载协同详情…</div>}
          >
            <RunDetail
              key={JSON.stringify([
                identity,
                liveSelected.target_type,
                liveSelected.target_id,
                liveSelected.run_id,
              ])}
              target={liveSelected}
              chatLabels={
                chat
                  ? {
                      me: "我",
                      assistant: "助手",
                      compose: "输入消息…",
                      send: "发送",
                    }
                  : undefined
              }
              speakerNames={Object.fromEntries(
                targets
                  .filter((t) => t.target_type === "assistant")
                  .map((t) => [t.target_id, t.title]),
              )}
              onStarted={(id) => {
                const chat = targets.find(
                  (item) =>
                    item.target_type === "thread" && item.target_id === id,
                );
                if (chat) setSelected(chat);
              }}
              api={api}
              identity={identity}
              onDenied={(denied) => {
                onDenied(denied);
                setSelected(null);
              }}
              taskPicker={null}
            />
          </Suspense>
          {liveSelected.target_type === "team_task" && (
            <MobileRepoGrantsCard
              groupId={liveSelected.target_id}
              v1Api={v1Api}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.shell}>
      {!subDetailOpen && (
        <>
          <header className={styles.topBar}>
            <button
              type="button"
              className={styles.topLeft}
              aria-label="切换电脑空间与账号"
              onClick={() => {
                tapHaptic();
                setSpaceSheetOpen(true);
              }}
            >
              <span className={styles.userAvatar}>
                {((accountLabel || deviceName).trim()[0] || "O").toUpperCase()}
              </span>
              <div className={styles.titleBlock}>
                <h1>{tabTitle[tab]}</h1>
                <span className={styles.connectionLine} data-online={online}>
                  {statusText}
                </span>
              </div>
            </button>
            <div className={styles.topActions}>
              {tab === "messages" && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  aria-label="待我审批"
                  onClick={() => {
                    setTab("board");
                    setBoardFilter("pending");
                  }}
                >
                  <Bell size={20} />
                  {totalPending > 0 && (
                    <span className={styles.badge}>{totalPending}</span>
                  )}
                </button>
              )}
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="搜索"
                aria-pressed={searchOpen}
                onClick={() => {
                  setSearchOpen((v) => !v);
                  if (searchOpen) setSearchQuery("");
                }}
              >
                {searchOpen ? <X size={20} /> : <Search size={20} />}
              </button>
              {(tab === "messages" || tab === "board") && (
                <button
                  type="button"
                  className={styles.iconBtn}
                  data-testid="mobile-publish-task-btn"
                  aria-label={v1Api ? "发布任务" : "选择助手"}
                  onClick={() => {
                    tapHaptic();
                    if (v1Api) setPublishOpen(true);
                    else {
                      setTab("messages");
                      setMsgFilter("assistant");
                      setSearchQuery("");
                    }
                  }}
                >
                  <Plus size={21} />
                </button>
              )}
            </div>
          </header>

          {searchOpen && (
            <div className={styles.searchBar}>
              <Search size={15} />
              <input
                type="search"
                autoFocus
                placeholder={`搜索${tabTitle[tab]}…`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className={styles.clearBtn}
                  onClick={() => setSearchQuery("")}
                  aria-label="清空搜索"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}
        </>
      )}

      <main
        className={styles.content}
        style={
          subDetailOpen ? { overflow: "hidden", paddingBottom: 0 } : undefined
        }
      >
        {(tab === "messages" || (tab === "sessions" && !v1Api)) && (
          <>
            {tab === "messages" && (
              <div className={styles.pillRow}>
                {(
                  [
                    ["all", "全部"],
                    ...(!v1Api ? [["assistant", "助手"] as const] : []),
                    ["team_task", "发布任务"],
                    ["group", "协作群聊"],
                    ["thread", "会话"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={styles.pill}
                    data-active={msgFilter === key || undefined}
                    onClick={() => setMsgFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <div className={styles.list}>
              {messageItems.map((item) => (
                <button
                  key={`${item.target_type}:${item.target_id}`}
                  type="button"
                  className={styles.messageRow}
                  onClick={() => openTarget(item)}
                >
                  <span
                    className={styles.itemAvatar}
                    data-tone={targetAvatarTone(item.target_type)}
                  >
                    {item.target_type === "team_task" ? (
                      <ListChecks size={19} />
                    ) : item.target_type === "group" ? (
                      <Users size={19} />
                    ) : (
                      <Bot size={19} />
                    )}
                  </span>
                  <div className={styles.rowBody}>
                    <div className={styles.rowHead}>
                      <strong>{item.title || item.target_id}</strong>
                      <span className={styles.rowMeta}>
                        {t("remote.status." + item.status, {
                          defaultValue: item.status,
                        })}
                      </span>
                    </div>
                    <div className={styles.rowSub}>
                      <span>
                        {item.target_type === "team_task"
                          ? "带审批态任务消息 · 同步看板"
                          : item.target_type === "group"
                          ? "协作群聊 · 只读同步"
                          : item.target_type === "assistant"
                          ? "发送消息，开启新会话"
                          : item.capabilities.includes("reply")
                          ? "个人会话 · 可续聊"
                          : "个人会话"}
                      </span>
                      {item.target_type === "team_task" &&
                        hasActivePending(item) && (
                          <em className={styles.pendingTag}>
                            待确认 {item.pending_count}
                          </em>
                        )}
                    </div>
                  </div>
                </button>
              ))}
              {messageItems.length === 0 && (
                <div className={styles.emptyState}>
                  <MessageCircle size={28} />
                  <p>暂无匹配的协同消息</p>
                </div>
              )}
            </div>
          </>
        )}

        {tab === "sessions" && v1Api && (
          <MobileSessionsTab
            v1Api={v1Api}
            searchQuery={searchQuery}
            initialWorkspaceFilter={sessionWsFilter}
            onClearWorkspaceFilter={() => setSessionWsFilter(null)}
            onOpenWorkspace={(workspaceId) => {
              setWsJumpId(workspaceId);
              setSubDetailOpen(false);
              setTab("workspaces");
            }}
            onDetailVisibilityChange={setSubDetailOpen}
          />
        )}

        {tab === "workspaces" && (
          <MobileWorkspacesTab
            v1Api={v1Api}
            searchQuery={searchQuery}
            initialWorkspaceId={wsJumpId}
            onClearInitialWorkspace={() => setWsJumpId(null)}
            onOpenSessionsForWorkspace={(workspaceId) => {
              setSessionWsFilter(workspaceId);
              setSubDetailOpen(false);
              setTab("sessions");
            }}
            onDetailVisibilityChange={setSubDetailOpen}
          />
        )}

        {tab === "board" && (
          <>
            <div className={styles.pillRow}>
              <button
                type="button"
                className={styles.pill}
                data-active={boardFilter === "pending" || undefined}
                onClick={() => setBoardFilter("pending")}
              >
                待我审批 {pendingTaskCount > 0 ? pendingTaskCount : ""}
              </button>
              <button
                type="button"
                className={styles.pill}
                data-active={boardFilter === "active" || undefined}
                onClick={() => setBoardFilter("active")}
              >
                进行中 {activeTaskCount > 0 ? activeTaskCount : ""}
              </button>
              <button
                type="button"
                className={styles.pill}
                data-active={boardFilter === "all" || undefined}
                onClick={() => setBoardFilter("all")}
              >
                全部 {allTaskCount}
              </button>
            </div>

            <div className={styles.sectionList} data-testid="mobile-board-tab">
              {groupedBoard.map((group) => {
                const open = !collapsedGroups.has(group.key);
                return (
                  <div key={group.key} className={styles.taskGroup}>
                    <button
                      type="button"
                      className={styles.groupHeader}
                      onClick={() => toggleGroup(group.key)}
                    >
                      {open ? (
                        <ChevronDown size={15} />
                      ) : (
                        <ChevronRight size={15} />
                      )}
                      {group.key === "waiting" ? (
                        <Clock3 size={14} className={styles.brandIcon} />
                      ) : group.key === "running" ? (
                        <CircleDot size={14} className={styles.brandIcon} />
                      ) : (
                        <CheckCircle2 size={14} className={styles.mutedIcon} />
                      )}
                      <span>{group.label}</span>
                      <small>{group.items.length}</small>
                    </button>
                    {open &&
                      group.items.map((item, idx) => (
                        <button
                          key={`${item.target_type}:${item.target_id}`}
                          type="button"
                          className={styles.taskCard}
                          data-testid={`mobile-board-card-${item.target_id}`}
                          onClick={() => openTarget(item)}
                        >
                          <div className={styles.taskTitleRow}>
                            <ShieldCheck
                              size={16}
                              className={styles.brandIcon}
                            />
                            <strong>{item.title || item.target_id}</strong>
                          </div>
                          <div className={styles.taskMetaRow}>
                            <span>
                              T-{idx + 1} ·{" "}
                              {t("remote.status." + item.status, {
                                defaultValue: item.status,
                              })}
                            </span>
                            {hasActivePending(item) && (
                              <em className={styles.pendingTag}>
                                待审批 {item.pending_count}
                              </em>
                            )}
                          </div>
                        </button>
                      ))}
                  </div>
                );
              })}
              {groupedBoard.length === 0 && (
                <div className={styles.emptyState}>
                  <LayoutGrid size={28} />
                  <p>当前筛选下暂无看板任务</p>
                </div>
              )}
            </div>
          </>
        )}
      </main>

      {!subDetailOpen && (
        <nav className={styles.bottomNav} aria-label="底部主导航">
          <button
            type="button"
            className={styles.navItem}
            data-testid="mobile-nav-messages"
            data-active={tab === "messages" || undefined}
            onClick={() => switchTab("messages")}
          >
            <MessageCircle size={22} />
            <span>消息</span>
          </button>
          <button
            type="button"
            className={styles.navItem}
            data-testid="mobile-nav-sessions"
            data-active={tab === "sessions" || undefined}
            onClick={() => switchTab("sessions")}
          >
            <MessageSquareText size={22} />
            <span>会话</span>
          </button>
          <button
            type="button"
            className={styles.navItem}
            data-testid="mobile-nav-workspaces"
            data-active={tab === "workspaces" || undefined}
            onClick={() => switchTab("workspaces")}
          >
            <FolderOpen size={22} />
            <span>工作区</span>
          </button>
          <button
            type="button"
            className={styles.navItem}
            data-testid="mobile-nav-board"
            data-active={tab === "board" || undefined}
            onClick={() => switchTab("board")}
          >
            <LayoutGrid size={22} />
            <span>看板</span>
            {totalPending > 0 && (
              <span className={styles.navDot} aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className={styles.navItem}
            data-testid="mobile-nav-more"
            data-active={moreOpen || undefined}
            onClick={() => {
              tapHaptic();
              setMoreOpen(true);
            }}
          >
            <Ellipsis size={22} />
            <span>更多</span>
          </button>
        </nav>
      )}

      <MobilePublishTaskSheet
        open={publishOpen}
        v1Api={v1Api}
        onClose={() => setPublishOpen(false)}
        onPublished={() => {
          onReconnect();
          setTab("board");
          setBoardFilter("all");
        }}
      />

      {spaceSheetOpen && (
        <div
          className={styles.sheetBackdrop}
          onClick={() => setSpaceSheetOpen(false)}
        >
          <section
            className={styles.moreSheet}
            aria-label="我的空间与账号"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.sheetHeader}>
              <strong>
                {accountLabel ? `${accountLabel} · 我的空间` : "我的电脑空间"}
              </strong>
              <button
                type="button"
                className={styles.sheetAction}
                onClick={() => setSpaceSheetOpen(false)}
              >
                完成
              </button>
            </div>
            <div className={styles.spaceList}>
              {(spaces.length > 0
                ? spaces
                : [
                    {
                      space_id: "local",
                      name: serverHost || "Oteam 桌面端",
                      hostname: serverHost || "local",
                      platform: "desktop",
                      kind: "desktop" as const,
                      online,
                      remote_ws_enabled: false,
                      target_count: targets.length,
                      pending_count: totalPending,
                      ws_path: "/api/remote/connect",
                    },
                  ]
              ).map((space) => {
                const isActive =
                  (activeSpace?.space_id ?? "local") === space.space_id;
                return (
                  <button
                    key={space.space_id}
                    type="button"
                    className={styles.spaceItem}
                    data-active={isActive || undefined}
                    onClick={() => {
                      onSelectSpace?.(space.space_id);
                      setSpaceSheetOpen(false);
                    }}
                  >
                    <span className={styles.itemAvatar} data-tone="indigo">
                      <MonitorSmartphone size={20} />
                    </span>
                    <div className={styles.actionCopy}>
                      <strong>{space.name}</strong>
                      <small>
                        {space.online ? "在线" : "离线"} · {space.target_count}{" "}
                        个协同目标
                        {space.pending_count > 0
                          ? ` · ${space.pending_count} 待审批`
                          : ""}
                      </small>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className={styles.spaceActions}>
              <button
                type="button"
                onClick={() => {
                  setSpaceSheetOpen(false);
                  onReconnect();
                }}
              >
                <RefreshCw size={15} />
                刷新空间
              </button>
              <button
                type="button"
                data-danger="true"
                onClick={() => {
                  setSpaceSheetOpen(false);
                  onForgetDevice();
                }}
              >
                <LogOut size={15} />
                退出 / 切换账号
              </button>
            </div>
          </section>
        </div>
      )}

      {moreOpen && (
        <div
          className={styles.sheetBackdrop}
          onClick={() => setMoreOpen(false)}
        >
          <section
            className={styles.moreSheet}
            aria-label="更多功能"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.sheetHeader}>
              <strong>更多与设备状态</strong>
              <button
                type="button"
                className={styles.sheetAction}
                onClick={() => setMoreOpen(false)}
              >
                完成
              </button>
            </div>
            <div className={styles.moreGrid}>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  if (v1Api) setPublishOpen(true);
                  else {
                    setTab("messages");
                    setMsgFilter("assistant");
                    setSearchQuery("");
                  }
                }}
              >
                <span className={styles.gridIcon}>
                  <Plus size={22} />
                </span>
                <span>{v1Api ? "发布任务" : "选择助手"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  setTab("board");
                  setBoardFilter("pending");
                }}
              >
                <span className={styles.gridIcon}>
                  <ShieldCheck size={22} />
                </span>
                <span>待我审批</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onReconnect();
                }}
              >
                <span className={styles.gridIcon}>
                  <RefreshCw size={22} />
                </span>
                <span>刷新同步</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onToggleDark();
                }}
              >
                <span className={styles.gridIcon}>
                  {dark ? <Sun size={22} /> : <Moon size={22} />}
                </span>
                <span>{dark ? "浅色模式" : "深色模式"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenPairing();
                }}
              >
                <span className={styles.gridIcon}>
                  <ScanLine size={22} />
                </span>
                <span>配对 / 换服</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  setSpaceSheetOpen(true);
                }}
              >
                <span className={styles.gridIcon}>
                  <Sparkles size={22} />
                </span>
                <span>电脑空间</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onForgetDevice();
                }}
              >
                <span className={styles.gridIcon} data-danger="true">
                  <LogOut size={22} />
                </span>
                <span>退出登录</span>
              </button>
            </div>
            <div className={styles.sheetFoot}>
              <SlidersHorizontal size={13} />
              <span>
                Oteam Android v1.0 · {deviceName || "Android"} ({identity})
              </span>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
