import { Search, X } from "lucide-react";
import type {
  PanoramaFilters,
  PanoramaRow,
  PanoramaStatus,
} from "./panoramaModel";
import styles from "./SessionPanorama.module.less";

type Tab = "sessions" | "assistants";
type GroupBy = "owner" | "chat";

export const panoramaStatusLabels: Record<PanoramaStatus, string> = {
  waiting: "等你处理",
  running: "进行中",
  stopped: "已停止",
  idle: "无活动",
};

export function SessionPanoramaToolbar({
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
}: {
  tab: Tab;
  changeTab: (tab: Tab) => void;
  onClose: () => void;
  activeAssistants: number;
  knownAssistants: number;
  scope: PanoramaRow[];
  filters: PanoramaFilters;
  setFilter: <K extends keyof PanoramaFilters>(
    key: K,
    value: PanoramaFilters[K],
  ) => void;
  groupBy: GroupBy;
  setGroupBy: (group: GroupBy) => void;
  all: PanoramaRow[];
  showIdle: boolean;
  setShowIdle: (value: boolean) => void;
}) {
  const tabs = [
    ["sessions", "会话全景"],
    ["assistants", "助手全景"],
  ] as const;

  return (
    <header className={styles.header}>
      <div className={styles.heading}>
        <div className={styles.tabs} role="group" aria-label="全景视图">
          {tabs.map(([id, name]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => changeTab(id)}
            >
              {name}
            </button>
          ))}
        </div>
        <span className={styles.description}>
          {tab === "sessions"
            ? "从发起者或对话查看会话进度"
            : "谁在和助手协作，助手在处理哪些会话"}
        </span>
        <button
          type="button"
          className={styles.close}
          aria-label="关闭全景"
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </div>
      <div className={styles.stats}>
        {tab === "assistants" && (
          <div className={styles.assistantCount}>
            <b>
              {activeAssistants}/{knownAssistants}
            </b>
            <small>有会话的助手</small>
          </div>
        )}
        {(
          [["", "会话"], ...Object.entries(panoramaStatusLabels)] as Array<
            ["" | PanoramaStatus, string]
          >
        ).map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={filters.status === id}
            onClick={() => setFilter("status", id)}
          >
            <b>
              {id
                ? scope.filter((row) => row.status === id).length
                : scope.length}
            </b>
            <small>
              {id && <i className={styles.dot} data-status={id} />}
              {name}
            </small>
          </button>
        ))}
      </div>
      <div className={styles.filters}>
        {tab === "sessions" && (
          <div className={styles.segment} role="group" aria-label="分组方式">
            <button
              type="button"
              aria-pressed={groupBy === "owner"}
              onClick={() => setGroupBy("owner")}
            >
              按发起者
            </button>
            <button
              type="button"
              aria-pressed={groupBy === "chat"}
              onClick={() => setGroupBy("chat")}
            >
              按对话
            </button>
          </div>
        )}
        <div className={styles.segment} role="group" aria-label="归属">
          {(
            [
              ["", "全部"],
              ["me", "我的"],
              ["other", "其他人"],
              ["local", "本机"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filters.owner === id}
              onClick={() => setFilter("owner", id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={styles.segment} role="group" aria-label="时间">
          {[
            [1, "今天"],
            [7, "7 天"],
            [30, "30 天"],
            [0, "全部时间"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filters.days === id}
              onClick={() => setFilter("days", Number(id))}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          className={styles.select}
          aria-label="模型或执行引擎"
          value={filters.engine}
          onChange={(event) => setFilter("engine", event.target.value)}
        >
          <option value="">全部模型 / 引擎</option>
          {[...new Set(all.map((r) => r.engine).filter(Boolean))]
            .sort()
            .map((engine) => (
              <option key={engine}>{engine}</option>
            ))}
        </select>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={filters.includeChats}
            onChange={(e) => setFilter("includeChats", e.target.checked)}
          />
          含助手对话
        </label>
        {tab === "assistants" && (
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={showIdle}
              onChange={(e) => setShowIdle(e.target.checked)}
            />
            含空闲助手
          </label>
        )}
        <label className={styles.search}>
          <Search size={14} />
          <input
            aria-label="搜索全景"
            placeholder="搜索会话、项目或助手"
            value={filters.query}
            onChange={(e) => setFilter("query", e.target.value)}
          />
        </label>
      </div>
    </header>
  );
}
