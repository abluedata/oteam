import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppPage,
  AppRecord,
  AppResult,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { accessExpired, observeApp, responseStatus } from "./appRefresh";
import type { BoardSpec } from "./boardSpec";

export const tableLimit = 1000;

export type Filter = "all" | "open" | "late" | "done";
export function recordText(value: unknown) {
  return typeof value === "string" ? value : "";
}
export function recordStatus(row: AppRecord, today: string) {
  return row.data.done === true
    ? "done"
    : recordText(row.data.due) && recordText(row.data.due) < today
    ? "late"
    : "open";
}

type Query = {
  id: string;
  page: { version: number };
  api?: WorkspaceAppsApi;
  active: boolean;
  refreshKey?: number;
};

type Snapshot = {
  meta: AppResult;
  tables: Map<string, AppRecord[]>;
};
type Issue = "offline" | "changed" | "denied";

async function readBoardRows(
  api: WorkspaceAppsApi,
  id: string,
  version: number,
  board: BoardSpec,
  previous: Snapshot | undefined,
  disposed: () => boolean,
) {
  const tables = [board.table];
  if (version && board.blocks.some((b) => b.type === "Source"))
    tables.push("source");
  if (version && board.blocks.some((b) => b.type === "Events"))
    tables.push("events");
  // Only advertise stamps for tables actually held by this viewer. One
  // response covers the full board, even if another editor saves mid-read.
  const known: Record<string, string> = Object.fromEntries(
    tables.map((name) => {
      const stamp = previous?.meta.changes?.stamps[name];
      return [
        name,
        previous?.tables.has(name) && typeof stamp === "string" ? stamp : "",
      ];
    }),
  );
  const meta = await api.runtime(id, version, {
    op: "changes",
    table: board.table,
    known,
  });
  if (disposed()) return;
  const changes = meta.changes;
  if (!changes?.tables) throw new Error("missing board snapshot");
  const result = new Map<string, AppRecord[]>();
  for (const name of tables) {
    const stamp = changes.stamps[name];
    if (typeof stamp !== "string" || !stamp) {
      result.set(name, []);
      continue;
    }
    const rows =
      known[name] === stamp ? previous?.tables.get(name) : changes.tables[name];
    // Never replace a verified total with an incomplete response.
    if (!Array.isArray(rows) || !rows.length || rows.length > tableLimit)
      throw new Error("incomplete board snapshot");
    result.set(name, rows);
  }
  return { meta, tables: result };
}

// A promoted record is an editable copy matched by the external business id.
function combine(snapshot: Snapshot | undefined, tableName: string) {
  const origins = new Map<string, { table: string; key: string }>();
  const skipped = { invalid: 0, duplicate: 0 };
  if (!snapshot) return { origins, skipped, result: undefined };
  const rows = snapshot.tables.get(tableName)?.slice() ?? [];
  const keys = new Set(rows.map((row) => row.data.sourceKey));
  for (const table of ["source", "events"]) {
    const latest = new Map<string, AppRecord>();
    for (const row of snapshot.tables.get(table) ?? []) {
      const { title, due, id } = row.data;
      if (
        typeof title !== "string" ||
        !title.trim() ||
        typeof due !== "string" ||
        due.startsWith("0000-") ||
        !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
        !Number.isFinite(Date.parse(due)) ||
        new Date(due).toISOString().slice(0, 10) !== due
      ) {
        skipped.invalid++;
        continue;
      }
      const key =
        table +
        ":" +
        ((typeof id === "string" && id.trim()) || typeof id === "number"
          ? String(id).trim()
          : table === "source"
          ? JSON.stringify([title, due])
          : row.id);
      if (keys.has(key)) continue;
      if (latest.has(key)) skipped.duplicate++;
      latest.set(key, row);
    }
    for (const [key, row] of latest) {
      origins.set(row.id, { table, key });
      rows.push(row);
    }
  }
  return { origins, skipped, result: { ...snapshot.meta, rows } };
}

export function useBoardRows(
  { id, page, api, active, refreshKey }: Query,
  board: BoardSpec,
) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const last = useRef<Snapshot>();
  const [checked, setChecked] = useState(0);
  const [failure, setFailure] = useState<Issue>();
  const [release, setRelease] = useState<AppPage>();
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh((n) => n + 1), []);
  const fail = useCallback((e: unknown) => {
    const status = responseStatus(e);
    if (accessExpired(e)) {
      last.current = undefined;
      setSnapshot(undefined);
      setRelease(undefined);
      setFailure(status === 409 ? "changed" : "denied");
      return false;
    }
    setFailure("offline");
    return true;
  }, []);
  useEffect(() => {
    if (!api || !active) return;
    return observeApp(
      async (obsolete) => {
        let value: Snapshot | undefined;
        try {
          // While someone is deciding how to move their unsaved work to a
          // new release, keep checking access without downloading its HTML.
          if (release && release.version !== page.version) {
            await api.check(id, release.version);
            if (!obsolete()) setFailure("changed");
            return;
          }
          value = await readBoardRows(
            api,
            id,
            page.version,
            board,
            last.current,
            obsolete,
          );
        } catch (error) {
          if (
            obsolete() ||
            !page.version ||
            !last.current ||
            responseStatus(error) !== 409
          )
            throw error;
          // A pause, an access edit and a new release can all invalidate a
          // read. Only an authorized live page can keep a form mounted.
          const next = await api.page(id);
          if (obsolete()) return;
          if (next.version !== page.version) {
            setRelease(next);
            setFailure("changed");
            return;
          }
          value = await readBoardRows(
            api,
            id,
            page.version,
            board,
            last.current,
            obsolete,
          );
        }
        if (!value || obsolete()) return;
        setRelease(undefined);
        last.current = value;
        setSnapshot(value);
        // A fast phone clock must not turn today's contracts overdue. Keep
        // the last verified business date with its snapshot while offline.
        const at = value.meta.changes?.checked_at;
        setChecked(at === undefined ? Date.now() : at * 1000);
        setFailure(undefined);
      },
      fail,
      () => setFailure("offline"),
    );
  }, [
    api,
    id,
    active,
    page.version,
    board,
    refresh,
    refreshKey,
    fail,
    release,
  ]);
  const combined = useMemo(
    () => combine(snapshot, board.table),
    [snapshot, board.table],
  );
  return {
    ...combined,
    release,
    checked,
    failure,
    reload,
    feeds: snapshot?.tables,
    fail,
  };
}
