import {
  createContext,
  useContext,
  useState,
  useMemo,
  type ReactNode,
} from "react";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "@json-render/react";
import {
  AlertCircle,
  Bot,
  Check,
  ChevronDown,
  Circle,
  CircleCheck,
  FileText,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AppPage,
  AppRecord,
  AppOperation,
  AppRowData,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import { readBoard, renderSpec, type BoardSpec } from "./boardSpec";
import { useBoardRows } from "./boardRows";
import controls from "./viewer.module.less";
import styles from "./business.module.less";

type Props = {
  id: string;
  page: AppPage;
  api?: WorkspaceAppsApi;
  timezone: string;
  ask: (text: string) => Promise<string>;
  active: boolean;
  managed?: boolean;
};
type TextBlock = ComponentRenderProps<{ text: string }>;
type Filter = "all" | "open" | "late" | "done";

function day(timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
function field(value: unknown) {
  return typeof value === "string" ? value : "";
}
function status(row: AppRecord, today: string) {
  return row.data.done === true
    ? "done"
    : field(row.data.due) && field(row.data.due) < today
    ? "late"
    : "open";
}
const Context = createContext<
  | (Props &
      ReturnType<typeof useBoardRows> & {
        board: BoardSpec;
        today: string;
        filter: Filter;
        setFilter: (v: Filter) => void;
      })
  | null
>(null);

function Summary({ element }: TextBlock) {
  const { result, today, filter, setFilter } = useContext(Context)!;
  const { t } = useTranslation();
  const rows = result?.rows ?? [];
  return (
    <section aria-label={element.props.text} className={styles.summary}>
      <h3>{element.props.text}</h3>
      <div>
        {(["all", "open", "late", "done"] as const).map((key) => (
          <button
            key={key}
            data-status={key}
            aria-pressed={key === filter}
            onClick={() => setFilter(key)}
          >
            {t("workspaceApps.board." + key)}
            <strong>
              {key === "all"
                ? rows.length
                : rows.filter((row) => status(row, today) === key).length}
            </strong>
          </button>
        ))}
      </div>
    </section>
  );
}

function RecordForm({
  row,
  busy,
  onSave,
  onClose,
}: {
  row: AppRecord | null;
  busy: boolean;
  onSave: (data: AppRowData) => void;
  onClose: () => void;
}) {
  const { board } = useContext(Context)!;
  const { t } = useTranslation();
  const [title, setTitle] = useState(field(row?.data.title));
  const [owner, setOwner] = useState(field(row?.data.owner));
  const [due, setDue] = useState(field(row?.data.due));
  return (
    <form
      className={styles.entry}
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim() && due)
          onSave({
            ...row?.data,
            title: title.trim(),
            owner: owner.trim(),
            due,
            done: row?.data.done === true,
          });
      }}
    >
      <label>
        {board.label}
        <input
          required
          maxLength={140}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <div className={styles.fields}>
        <label>
          {t("workspaceApps.board.owner")}
          <input
            maxLength={80}
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          />
        </label>
        <label>
          {t("workspaceApps.board.due")}
          <input
            type="date"
            required
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
      </div>
      <div className={controls.footer}>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className={controls.secondary}
        >
          {t("workspaceApps.cancel")}
        </button>
        <button
          disabled={busy || !title.trim() || !due}
          className={controls.primary}
        >
          {t("workspaceApps.board.save")}
        </button>
      </div>
    </form>
  );
}

function Records({ element }: TextBlock) {
  const { api, id, page, board, filter, today, result, reload, ask, origins } =
    useContext(Context)!;
  const { t } = useTranslation();
  const [editing, setEditing] = useState<AppRecord | null>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [answer, setAnswer] = useState("");
  const [search, setSearch] = useState("");
  const table = board.table;
  const writable = !!result?.writable;
  const items = (result?.rows ?? [])
    .filter(
      (row) =>
        (filter === "all" || status(row, today) === filter) &&
        [row.data.title, row.data.owner].some((value) =>
          field(value).toLowerCase().includes(search.trim().toLowerCase()),
        ),
    )
    .sort((a, b) => field(a.data.due).localeCompare(field(b.data.due)));
  async function save(action: AppOperation) {
    if (!api || !writable || busy) return;
    setBusy(true);
    setMessage("");
    try {
      await api.runtime(id, page.version, action);
      setEditing(undefined);
      setSearch("");
    } catch (e) {
      setMessage(apiErrorMessage(e, t("workspaceApps.failed"), t));
    } finally {
      reload();
      setBusy(false);
    }
  }
  async function analyze(row: AppRecord) {
    setAnswer("");
    setBusy(true);
    setMessage("");
    try {
      setAnswer(
        await ask(
          t("workspaceApps.board.prompt", { data: JSON.stringify(row.data) }),
        ),
      );
    } catch {
      setMessage(t("workspaceApps.board.cancelled"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.ledger}>
      <div className={styles.line}>
        <h3>{element.props.text}</h3>
        {writable && editing === undefined && (
          <button
            disabled={busy}
            className={controls.primary}
            onClick={() => setEditing(null)}
          >
            <Plus size={14} />
            {t("workspaceApps.board.add")}
          </button>
        )}
      </div>
      {editing !== undefined && writable && (
        <RecordForm
          row={editing}
          busy={busy}
          onClose={() => setEditing(undefined)}
          onSave={(data) =>
            void save(
              editing
                ? {
                    table,
                    op: "update",
                    id: editing.id,
                    revision: editing.revision,
                    data,
                  }
                : { table, op: "insert", data },
            )
          }
        />
      )}
      {message && (
        <p role="alert" className={controls.error}>
          {message}
        </p>
      )}
      {answer && (
        <div className={styles.answer} role="status">
          <strong>{t("workspaceApps.board.analysis")}</strong>
          <p>{answer}</p>
        </div>
      )}
      {!!result?.rows.length && (
        <input
          type="search"
          aria-label={t("workspaceApps.board.search")}
          placeholder={t("workspaceApps.board.search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {!items.length && (
        <div className={styles.empty}>
          <FileText size={23} />
          <p>
            {t(
              result?.rows.length
                ? "workspaceApps.noMatches"
                : "workspaceApps.board.empty",
            )}
          </p>
        </div>
      )}
      {items.map((row) => {
        const state = status(row, today);
        const origin = origins.get(row.id);
        const ref = { table, id: row.id, revision: row.revision };
        const locked = busy || editing !== undefined;
        return (
          <article key={row.id} data-status={state} className={styles.row}>
            <div>
              <strong>{field(row.data.title) || "—"}</strong>
              <small>
                {[
                  origin && t("workspaceApps.board." + origin.table),
                  field(row.data.owner),
                  field(row.data.due),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            <span>
              {state === "late" ? (
                <AlertCircle size={13} />
              ) : state === "done" ? (
                <CircleCheck size={13} />
              ) : (
                <Circle size={12} />
              )}
              {t("workspaceApps.board." + state)}
            </span>
            <div className={styles.actions}>
              {result?.agent && (
                <button
                  disabled={locked}
                  className={controls.link}
                  onClick={() => void analyze(row)}
                >
                  <Bot size={15} />
                  {t("workspaceApps.board.ask")}
                </button>
              )}
              {writable && origin && (
                <button
                  disabled={locked}
                  className={controls.link}
                  onClick={() =>
                    void save({
                      op: "insert",
                      table,
                      data: {
                        title: field(row.data.title),
                        due: field(row.data.due),
                        owner: field(row.data.owner),
                        done: row.data.done === true,
                        sourceKey: origin.key,
                      },
                    })
                  }
                >
                  {t("workspaceApps.board.track")}
                </button>
              )}
              {writable && !origin && (
                <>
                  <button
                    disabled={locked}
                    className={controls.link}
                    onClick={() =>
                      void save({
                        ...ref,
                        op: "update",
                        data: { ...row.data, done: state !== "done" },
                      })
                    }
                  >
                    <Check size={14} />
                    {t(
                      state === "done"
                        ? "workspaceApps.board.reopen"
                        : "workspaceApps.board.complete",
                    )}
                  </button>
                  <button
                    disabled={locked}
                    className={controls.iconBtn}
                    aria-label={t("workspaceApps.board.edit")}
                    onClick={() => setEditing(row)}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    disabled={locked}
                    className={controls.iconBtn}
                    aria-label={t("workspaceApps.board.remove")}
                    onClick={() => {
                      if (
                        window.confirm(
                          t("workspaceApps.board.deleteConfirm", {
                            title: field(row.data.title),
                          }),
                        )
                      )
                        void save({ ...ref, op: "delete" });
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}

function Incoming({ element }: TextBlock) {
  const ctx = useContext(Context)!;
  const { t } = useTranslation();
  const table = element.type === "Source" ? "source" : "events";
  const { result, failure, reload } = ctx.feeds[table];
  const [error, setError] = useState("");
  if (!ctx.page.version || !ctx.api) return null;
  async function remove(row: AppRecord) {
    if (!window.confirm(t("workspaceApps.board.removeEventConfirm"))) return;
    try {
      await ctx.api!.runtime(ctx.id, ctx.page.version, {
        op: "delete",
        table,
        id: row.id,
        revision: row.revision,
      });
      setError("");
      reload();
    } catch (e) {
      setError(apiErrorMessage(e, t("workspaceApps.failed"), t));
    }
  }
  return (
    <details className={styles.feed}>
      {error && <p role="alert">{error}</p>}
      <summary>
        <ChevronDown size={15} />
        {element.props.text}
      </summary>
      {failure ? (
        <button className={controls.link} onClick={reload}>
          {failure} · {t("workspaceApps.retry")}
        </button>
      ) : !result ? (
        <p>{t("workspaceApps.loading")}</p>
      ) : !result.rows.length ? (
        <p>{t("workspaceApps.board.noInput")}</p>
      ) : (
        result.rows.map((row) => (
          <div key={row.id}>
            <pre>{JSON.stringify(row.data, null, 2)}</pre>
            {table === "events" && ctx.managed && (
              <button
                className={controls.danger}
                onClick={() => void remove(row)}
              >
                {t("workspaceApps.board.removeEvent")}
              </button>
            )}
          </div>
        ))
      )}
    </details>
  );
}
const registry: ComponentRegistry = {
  Board: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Heading: ({ element }: TextBlock) => <h2>{element.props.text}</h2>,
  Note: ({ element }: TextBlock) => <p>{element.props.text}</p>,
  Summary,
  Records,
  Source: Incoming,
  Events: Incoming,
};

function Board(props: Props & { board: BoardSpec }) {
  const { t } = useTranslation();
  const state = useBoardRows(props, props.board);
  const [filter, setFilter] = useState<Filter>("all");
  const spec = useMemo(() => renderSpec(props.board), [props.board]);
  return (
    <div className={styles.board}>
      <div className={styles.scope}>
        {t(
          !props.api
            ? "workspaceApps.board.preview"
            : !props.page.version
            ? "workspaceApps.board.draft"
            : state.result?.writable
            ? "workspaceApps.board.shared"
            : "workspaceApps.board.read",
        )}
      </div>
      {state.failure ? (
        <p role="alert">
          {state.failure}{" "}
          <button className={controls.link} onClick={state.reload}>
            {t("workspaceApps.retry")}
          </button>
        </p>
      ) : props.api && !state.result ? (
        <p>{t("workspaceApps.loading")}</p>
      ) : (
        <Context.Provider
          value={{
            ...props,
            ...state,
            filter,
            setFilter,
            today: day(props.timezone),
          }}
        >
          <JSONUIProvider registry={registry}>
            <Renderer spec={spec} registry={registry} />
          </JSONUIProvider>
        </Context.Provider>
      )}
    </div>
  );
}
export default function BusinessBoard(props: Props) {
  const { t } = useTranslation();
  const board = useMemo(() => readBoard(props.page.html), [props.page.html]);
  return board ? (
    <Board {...props} board={board} />
  ) : (
    <p role="alert" className={controls.error}>
      {t("workspaceApps.board.invalid")}
    </p>
  );
}
