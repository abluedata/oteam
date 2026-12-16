import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "antd";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  GitFork,
  Laptop,
  Maximize,
  Minus,
  Plus,
  UserRound,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  octopBotApi,
  type WorkspaceBot,
} from "../../api/modules/octopBot/botWorkspace";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { useAgent, type OctopAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { ProfileAvatar } from "../Admin/Users/ProfileAvatar";
import ExpertAgentAvatar from "../Chat/components/ExpertAgentAvatar";
import { BotCharacter } from "../OctopBot/BotCharacter";
import {
  chatPanoramaRow,
  filterPanoramaRows,
  localPanoramaRow,
  mergePanoramaRows,
  type PanoramaFilters,
  type PanoramaRow,
  type PanoramaStatus,
} from "./panoramaModel";
import {
  panoramaStatusLabels,
  SessionPanoramaToolbar,
} from "./SessionPanoramaToolbar";
import styles from "./SessionPanorama.module.less";

const owners = { me: "我", other: "其他人", local: "本机" };
const PAGE = 8;

function Identity({
  agent,
  bot,
  name,
  subtitle,
  active,
  person,
  me,
  local,
}: {
  agent?: OctopAgent;
  bot?: WorkspaceBot;
  name: string;
  subtitle: string;
  active?: PanoramaStatus;
  person?: boolean;
  me?: boolean;
  local?: boolean;
}) {
  const user = useCurrentUser();
  return (
    <span className={styles.identityContent}>
      {bot?.avatar || bot?.is_main ? (
        <BotCharacter
          bot={bot}
          size={34}
          animatedPortrait={false}
          badges={false}
          state={
            active === "waiting"
              ? "waiting"
              : active === "running"
              ? "working"
              : "idle"
          }
        />
      ) : agent || bot ? (
        <ExpertAgentAvatar
          iconUrl={agent?.icon_url ?? bot?.icon_url}
          iconName={agent?.icon_name ?? bot?.icon_name}
          color={agent?.color ?? bot?.color}
          size={34}
        />
      ) : me && (user?.avatar_url || user?.avatar_icon) ? (
        <ProfileAvatar
          className={styles.profileAvatar}
          url={user.avatar_url}
          icon={user.avatar_icon}
        />
      ) : (
        <span className={styles.fallbackIcon}>
          {person ? (
            <UserRound size={17} />
          ) : local ? (
            <Laptop size={17} />
          ) : (
            <Bot size={17} />
          )}
        </span>
      )}
      <span className={styles.identityText}>
        <strong title={name}>{name}</strong>
        <small>{subtitle}</small>
      </span>
    </span>
  );
}

export function SessionPanorama({
  sessions,
  onClose,
}: {
  sessions: LocalSessionSummary[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"sessions" | "assistants">("sessions");
  const [groupBy, setGroupBy] = useState<"owner" | "chat">("owner");
  const [filters, setFilters] = useState<PanoramaFilters>({
    query: "",
    owner: "",
    days: 7,
    engine: "",
    status: "",
    includeChats: true,
  });
  const [showIdle, setShowIdle] = useState(true);
  const [bots, setBots] = useState<WorkspaceBot[]>([]);
  const [chats, setChats] = useState<PanoramaRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [partial, setPartial] = useState(false);
  const [reload, setReload] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<HTMLDivElement>(null);
  const diagram = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const { agents } = useAgent();
  const timeZone = useServerTimezone();
  const agentIdsKey = JSON.stringify(
    (agents ?? [])
      .filter((a) => !a.bridge)
      .map((a) => a.agent_id)
      .sort(),
  );

  useEffect(() => {
    let stopped = false;
    setLoading(true);
    setPartial(false);
    async function load() {
      const layout = await octopBotApi.workspace().catch(() => null);
      if (stopped) return;
      setBots(layout?.bots ?? []);
      const ids = [
        ...new Set<string>([
          ...(JSON.parse(agentIdsKey) as string[]),
          ...(layout?.bots ?? []).map((b) => b.agent_id),
        ]),
      ];
      let incomplete = !layout;
      const rows: PanoramaRow[] = [];
      for (let i = 0; i < ids.length && !stopped; i += 6) {
        await Promise.all(
          ids.slice(i, i + 6).map(async (id) => {
            try {
              const threads = await octopThreadsApi.list(id, 50);
              for (const row of threads) {
                if (
                  row.channel_type === "dashboard" &&
                  (row.has_messages !== false ||
                    row.turn_active ||
                    row.awaiting_user)
                ) {
                  rows.push(chatPanoramaRow(id, row));
                }
              }
            } catch {
              incomplete = true;
            }
          }),
        );
      }
      if (!stopped) {
        setChats(rows);
        setPartial(incomplete);
        setLoading(false);
      }
    }
    void load();
    return () => {
      stopped = true;
    };
  }, [agentIdsKey, reload]);

  const agentMap = useMemo(
    () => new Map((agents ?? []).map((a) => [a.agent_id, a])),
    [agents],
  );
  const botMap = useMemo(
    () => new Map(bots.map((b) => [b.agent_id, b])),
    [bots],
  );
  const names = useMemo(
    () =>
      new Map([
        ...[...agentMap.values()].map((a) => [a.agent_id, a.name] as const),
        ...bots.map((b) => [b.agent_id, b.name] as const),
      ]),
    [agentMap, bots],
  );
  const all = useMemo(
    () => mergePanoramaRows(sessions.map(localPanoramaRow), chats),
    [sessions, chats],
  );
  const scope = useMemo(
    () => filterPanoramaRows(all, { ...filters, status: "" }, names),
    [all, filters, names],
  );
  const rows = useMemo(
    () =>
      scope.filter((row) => !filters.status || row.status === filters.status),
    [scope, filters.status],
  );
  const buckets = useMemo(() => {
    const grouped = new Map<string, PanoramaRow[]>();
    for (const row of rows) {
      const id =
        tab === "assistants"
          ? row.agentId && names.has(row.agentId)
            ? row.agentId
            : "unlinked"
          : groupBy === "owner"
          ? row.owner
          : row.kind !== "session" && row.agentId
          ? row.agentId
          : "unlinked";
      const items = grouped.get(id) ?? [];
      items.push(row);
      grouped.set(id, items);
    }
    if (
      tab === "assistants" &&
      showIdle &&
      !filters.status &&
      !filters.owner &&
      !filters.engine
    ) {
      const query = filters.query.trim().toLocaleLowerCase();
      for (const [id, name] of names)
        if (!grouped.has(id) && name.toLocaleLowerCase().includes(query))
          grouped.set(id, []);
    }
    return [...grouped.entries()].sort(([a], [b]) => {
      const rank = (id: string) =>
        botMap.get(id)?.is_main || id === "me" ? 0 : id === "unlinked" ? 2 : 1;
      return rank(a) - rank(b);
    });
  }, [rows, tab, groupBy, names, showIdle, filters, botMap]);
  const activeAssistants = buckets.filter(
    ([id, list]) => id !== "unlinked" && list.length,
  ).length;
  const knownAssistants = buckets.filter(([id]) => id !== "unlinked").length;

  const setFilter = <K extends keyof PanoramaFilters>(
    key: K,
    value: PanoramaFilters[K],
  ) => setFilters((prev) => ({ ...prev, [key]: value }));
  function changeTab(next: typeof tab) {
    setTab(next);
    setCollapsed({});
    setExpanded({});
    setZoom(1);
    if (canvas.current) {
      canvas.current.scrollLeft = 0;
      canvas.current.scrollTop = 0;
    }
  }
  function setScale(value: number) {
    setZoom(Math.max(0.35, Math.min(1.5, Math.round(value * 100) / 100)));
  }
  function fit() {
    const view = canvas.current;
    const content = diagram.current;
    if (!view || !content) return;
    setScale(
      Math.min(
        1,
        (view.clientWidth - 28) / content.offsetWidth,
        (view.clientHeight - 28) / content.offsetHeight,
      ),
    );
    view.scrollLeft = 0;
    view.scrollTop = 0;
  }
  const when = (ts: number | null) =>
    ts ? formatServerDateTime(ts, timeZone) : "";

  function renderRows(items: PanoramaRow[], groupId: string) {
    return (
      <div className={styles.branches}>
        {items.slice(0, expanded[groupId] ? items.length : PAGE).map((r) => (
          <div key={r.id} className={styles.branch}>
            <Link
              to={r.href}
              className={styles.card}
              data-status={r.status}
              onClick={onClose}
            >
              <div className={styles.cardTop}>
                <i className={styles.dot} data-status={r.status} />
                <strong title={r.title}>{r.title || "未命名会话"}</strong>
                {r.kind !== "session" && (
                  <span className={styles.badge}>助手对话</span>
                )}
                <span className={styles.state} data-status={r.status}>
                  {panoramaStatusLabels[r.status]}
                </span>
              </div>
              <small className={styles.meta}>
                {[
                  r.engine,
                  r.workspace,
                  r.started && "开始 " + when(r.started),
                  r.updated && "最近 " + when(r.updated),
                ]
                  .filter(Boolean)
                  .join(" · ") || "暂无运行信息"}
              </small>
            </Link>
            {r.chatHref && (
              <Link
                className={styles.chatJump}
                to={r.chatHref}
                onClick={onClose}
              >
                原对话
              </Link>
            )}
          </div>
        ))}
        {items.length > PAGE && (
          <button
            className={styles.more}
            type="button"
            onClick={() =>
              setExpanded((prev) => ({ ...prev, [groupId]: !prev[groupId] }))
            }
          >
            {expanded[groupId]
              ? "收起会话"
              : "还有 " + (items.length - PAGE) + " 个"}{" "}
            <ChevronDown size={13} />
          </button>
        )}
      </div>
    );
  }
  function renderGroup([id, items]: [string, PanoramaRow[]], mirror = false) {
    const byOwner = tab === "sessions" && groupBy === "owner";
    const name = byOwner
      ? owners[id as keyof typeof owners]
      : names.get(id) || (tab === "sessions" ? "不在对话里" : "未关联助手");
    const waiting = items.filter((r) => r.status === "waiting").length;
    const running = items.filter((r) => r.status === "running").length;
    const status = waiting ? "waiting" : running ? "running" : undefined;
    const closed = !!collapsed[id];
    return (
      <div key={id} className={mirror ? styles.clusterMirror : styles.cluster}>
        <button
          type="button"
          className={styles.identity}
          aria-expanded={!closed}
          disabled={!items.length}
          onClick={() => setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }))}
        >
          <Identity
            agent={byOwner ? undefined : agentMap.get(id)}
            bot={byOwner ? undefined : botMap.get(id)}
            person={byOwner && id !== "local"}
            me={byOwner && id === "me"}
            local={id === "local"}
            name={name}
            subtitle={
              items.length +
              " 个会话" +
              (running ? " · " + running + " 个在跑" : "")
            }
            active={status}
          />
          {items.length > 0 &&
            (closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />)}
        </button>
        {!closed && items.length > 0 && renderRows(items, id)}
      </div>
    );
  }
  return (
    <Modal
      open
      onCancel={onClose}
      footer={null}
      closable={false}
      title={<span className={styles.srOnly}>Oteam 全景</span>}
      width="calc(100vw - 26px)"
      className={styles.modal}
      style={{ top: 12 }}
    >
      <div className={styles.frame}>
        <SessionPanoramaToolbar
          {...{
            tab,
            changeTab,
            onClose,
            activeAssistants,
            knownAssistants,
            scope,
            filters,
            setFilter,
            groupBy,
            setGroupBy,
            all,
            showIdle,
            setShowIdle,
          }}
        />
        {(loading || partial) && (
          <div className={styles.notice} role="status">
            {loading ? (
              "正在读取助手对话和外观…"
            ) : (
              <>
                部分助手数据暂不可用。
                <button type="button" onClick={() => setReload((v) => v + 1)}>
                  重试
                </button>
              </>
            )}
          </div>
        )}
        {tab === "sessions" && (
          <div className={styles.columnLabels}>
            <span>{groupBy === "owner" ? "发起者" : "对话"}</span>
            <span>会话 · {rows.length}</span>
          </div>
        )}
        <div
          ref={canvas}
          className={styles.canvas}
          onPointerDown={(event) => {
            if (
              event.button !== 0 ||
              (event.target as Element).closest("a,button,input,select")
            )
              return;
            drag.current = {
              x: event.clientX,
              y: event.clientY,
              left: event.currentTarget.scrollLeft,
              top: event.currentTarget.scrollTop,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            event.currentTarget.scrollLeft =
              drag.current.left - event.clientX + drag.current.x;
            event.currentTarget.scrollTop =
              drag.current.top - event.clientY + drag.current.y;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
        >
          {!buckets.length && !loading ? (
            <div className={styles.empty}>
              <GitFork size={23} />
              <strong>没有符合条件的会话</strong>
              <span>试试清除筛选，或选择更长的时间范围。</span>
              <button
                type="button"
                onClick={() =>
                  setFilters({
                    query: "",
                    owner: "",
                    days: 0,
                    engine: "",
                    status: "",
                    includeChats: true,
                  })
                }
              >
                清除筛选
              </button>
            </div>
          ) : tab === "sessions" ? (
            <div className={styles.list} ref={diagram} style={{ zoom }}>
              {buckets.map((bucket) => renderGroup(bucket))}
            </div>
          ) : (
            <div className={styles.network} ref={diagram} style={{ zoom }}>
              <div className={styles.lane}>
                {buckets
                  .filter((_, i) => i % 2 === 0)
                  .map((b) => renderGroup(b, true))}
              </div>
              <div className={styles.hub}>
                <Identity
                  person
                  me={filters.owner === "me"}
                  name={
                    filters.owner === "other"
                      ? "其他发起者"
                      : filters.owner === "local"
                      ? "本机"
                      : filters.owner === "me"
                      ? "我"
                      : "会话发起者"
                  }
                  subtitle={
                    rows.length + " 个会话 · " + knownAssistants + " 个助手"
                  }
                />
              </div>
              <div className={styles.lane}>
                {buckets
                  .filter((_, i) => i % 2 === 1)
                  .map((b) => renderGroup(b))}
              </div>
            </div>
          )}
        </div>
        <div className={styles.footer}>
          <span>每位助手最多显示最近 50 条对话</span>
          <div className={styles.zoom} aria-label="缩放">
            {tab === "assistants" && (
              <button
                type="button"
                onClick={() => {
                  const close = buckets.some(
                    ([id, list]) => list.length > 0 && !collapsed[id],
                  );
                  setCollapsed(
                    close
                      ? Object.fromEntries(buckets.map(([id]) => [id, true]))
                      : {},
                  );
                }}
              >
                {buckets.some(([id, list]) => list.length > 0 && !collapsed[id])
                  ? "全部收起"
                  : "全部展开"}
              </button>
            )}
            <button
              type="button"
              aria-label="缩小"
              onClick={() => setScale(zoom - 0.1)}
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              aria-label="重置缩放"
              onClick={() => setScale(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="放大"
              onClick={() => setScale(zoom + 0.1)}
            >
              <Plus size={14} />
            </button>
            <button type="button" onClick={fit}>
              <Maximize size={13} /> 适应窗口
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
