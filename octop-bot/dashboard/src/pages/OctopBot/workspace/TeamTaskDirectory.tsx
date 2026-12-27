import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  ListChecks,
  ListCollapse,
  PanelLeftClose,
  Plus,
  Search,
  Target,
} from "lucide-react";
import type { AiTeamTaskSummary } from "../../../api/modules/octopBot";
import { taskStatusMeta } from "../aiTeamUtils";
import styles from "./TeamTaskDirectory.module.less";

interface Props {
  tasks: AiTeamTaskSummary[];
  pageMode: boolean;
  visible: boolean;
  loading: boolean;
  selectedId?: string | null;
  showArchived: boolean;
  onShowArchived: (next: boolean) => void;
  onSelect: (id: string) => void;
  onNew?: (project?: string) => void;
  onCollapse?: () => void;
}

export function TeamTaskDirectory({
  tasks,
  pageMode,
  visible,
  loading,
  selectedId,
  showArchived,
  onShowArchived,
  onSelect,
  onNew,
  onCollapse,
}: Props) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [showRecent, setShowRecent] = useState(true);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [showWorkspaces, setShowWorkspaces] = useState(true);
  const [folderStates, setFolderStates] = useState(new Map<string, boolean>());
  if (!visible) return null;
  const query = search.trim().toLocaleLowerCase();
  const eligible = tasks.filter(
    (task) => task.group_kind !== "chat" && (showArchived || !task.archived_at),
  );
  const recent = eligible.filter((task) => !task.archived_at);
  const statusLabel = (task: AiTeamTaskSummary) => {
    const { tone } = taskStatusMeta(task.pipeline_stage, task);
    if (tone === "green") return t("octopBot.done", "已完成");
    if (tone === "brand") return t("octopBot.active", "进行中");
    return t("teamTaskDirectory.pending", "待处理");
  };
  const matchesTask = (task: AiTeamTaskSummary) =>
    [
      task.name,
      statusLabel(task),
      task.archived_at && t("teamTaskDirectory.archived", "已归档"),
      task.controlled && t("controlledGoal.title"),
      task.pipeline_stage === "awaiting_human" &&
        t("chat.sessionWaiting", "待确认"),
    ].some(
      (value) =>
        typeof value === "string" && value.toLocaleLowerCase().includes(query),
    );
  const projects = new Map<string, AiTeamTaskSummary[]>();
  for (const task of eligible) {
    const id = task.project_id || "default";
    const group = projects.get(id);
    if (group) group.push(task);
    else projects.set(id, [task]);
  }
  const label = (id: string) =>
    id === "default"
      ? t("teamTaskDirectory.defaultWorkspace", "默认工作区")
      : id;
  const isOpen = ([id, rows]: [string, AiTeamTaskSummary[]]) =>
    folderStates.get(id) ?? rows.some((task) => task.group_id === selectedId);
  const allOpen = projects.size > 0 && [...projects].every(isOpen);
  const matching = [...projects]
    .map(([id, rows]) => ({
      id,
      rows:
        query && !label(id).toLocaleLowerCase().includes(query)
          ? rows.filter(matchesTask)
          : rows,
    }))
    .filter((group) => group.rows.length);
  const showTask = (task: AiTeamTaskSummary, nested = false) => {
    const status = taskStatusMeta(task.pipeline_stage, task);
    const description = task.archived_at
      ? t("teamTaskDirectory.archived", "已归档")
      : task.controlled
      ? t("controlledGoal.title")
      : statusLabel(task);
    return (
      <button
        key={task.group_id}
        type="button"
        className={styles.task}
        data-nested={nested || undefined}
        title={task.name + " · " + description}
        aria-label={task.name}
        aria-current={selectedId === task.group_id ? "page" : undefined}
        onClick={() => onSelect(task.group_id)}
      >
        {task.controlled ? (
          <Target size={13} aria-hidden />
        ) : nested ? (
          <ListChecks size={13} aria-hidden />
        ) : (
          <span className={styles.dot} data-tone={status.tone} aria-hidden />
        )}
        <span>{task.name}</span>
        {task.archived_at ? (
          <Archive size={12} aria-label={description} />
        ) : !nested && task.time_label ? (
          <small>{task.time_label}</small>
        ) : null}
      </button>
    );
  };
  const newLabel = t("teamTaskDirectory.newTask", "新建团队任务");
  return (
    <nav
      className={styles.directory}
      data-oteam-directory="team-tasks"
      data-oteam-directory-mode={pageMode ? "page" : "pane"}
      aria-label={t("teamTaskDirectory.title", "团队任务")}
    >
      <header>
        <strong>{t("teamTaskDirectory.title", "团队任务")}</strong>
        {onNew && (
          <button
            type="button"
            title={newLabel}
            aria-label={newLabel}
            onClick={() => onNew()}
          >
            <Plus size={16} />
          </button>
        )}
        {onCollapse && (
          <button
            type="button"
            title={t("teamTaskDirectory.showLess", "收起")}
            aria-label={t("teamTaskDirectory.showLess", "收起")}
            onClick={onCollapse}
          >
            <PanelLeftClose size={15} />
          </button>
        )}
      </header>
      <label className={styles.search}>
        <Search size={14} aria-hidden />
        <input
          type="search"
          aria-label={t("teamTaskDirectory.search", "搜索任务、状态或工作区")}
          placeholder={t("teamTaskDirectory.search", "搜索任务、状态或工作区")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <div className={styles.scroll}>
        {!query && (
          <>
            <div className={styles.group}>
              <button
                type="button"
                aria-expanded={showRecent}
                onClick={() => setShowRecent(!showRecent)}
              >
                {showRecent ? <ChevronDown /> : <ChevronRight />}
                {t("teamTaskDirectory.recent", "最近任务")}
              </button>
            </div>
            {showRecent && (
              <>
                {(showAllRecent ? recent : recent.slice(0, 3)).map((task) =>
                  showTask(task),
                )}
                {recent.length > 3 && (
                  <button
                    type="button"
                    className={styles.more}
                    onClick={() => setShowAllRecent(!showAllRecent)}
                  >
                    {showAllRecent
                      ? t("teamTaskDirectory.showLess", "收起")
                      : t("teamTaskDirectory.showMore", "还有 {{count}} 个", {
                          count: recent.length - 3,
                        })}
                  </button>
                )}
              </>
            )}
            <div className={styles.group}>
              <button
                type="button"
                aria-expanded={showWorkspaces}
                onClick={() => setShowWorkspaces(!showWorkspaces)}
              >
                {showWorkspaces ? <ChevronDown /> : <ChevronRight />}
                {t("teamTaskDirectory.workspaces", "工作区")}
              </button>
              <button
                type="button"
                disabled={!projects.size}
                aria-label={
                  allOpen
                    ? t("teamTaskDirectory.collapseAll", "折叠全部工作区")
                    : t("teamTaskDirectory.expandAll", "展开全部工作区")
                }
                title={
                  allOpen
                    ? t("teamTaskDirectory.collapseAll", "折叠全部工作区")
                    : t("teamTaskDirectory.expandAll", "展开全部工作区")
                }
                onClick={() => {
                  setShowWorkspaces(true);
                  setFolderStates(
                    new Map([...projects.keys()].map((id) => [id, !allOpen])),
                  );
                }}
              >
                <ListCollapse />
              </button>
            </div>
          </>
        )}
        {(!!query || showWorkspaces) &&
          matching.map(({ id, rows }) => {
            const expanded = !!query || isOpen([id, rows]);
            return (
              <div key={id}>
                <div className={styles.project}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    disabled={!!query}
                    onClick={() =>
                      setFolderStates((old) => new Map(old).set(id, !expanded))
                    }
                  >
                    {expanded ? <FolderOpen size={15} /> : <Folder size={15} />}
                    <span>{label(id)}</span>
                  </button>
                  {onNew && (
                    <button
                      type="button"
                      aria-label={newLabel + " · " + label(id)}
                      title={newLabel + " · " + label(id)}
                      onClick={() => onNew(id)}
                    >
                      <Plus size={13} />
                    </button>
                  )}
                </div>
                {expanded && rows.map((task) => showTask(task, true))}
              </div>
            );
          })}
        {pageMode && !query && !eligible.length && (
          <p role="status">
            {loading
              ? t("teamTaskDirectory.loading", "加载任务中…")
              : t("teamTaskDirectory.empty", "暂无团队任务")}
          </p>
        )}
        {query && !matching.length && (
          <p>{t("teamTaskDirectory.noMatches", "没有匹配的任务或工作区")}</p>
        )}
      </div>
      <button
        type="button"
        className={styles.archived}
        aria-pressed={showArchived}
        onClick={() => onShowArchived(!showArchived)}
      >
        <Archive size={14} />
        {t("teamTaskDirectory.showArchived", "显示已归档")}
      </button>
    </nav>
  );
}
