import { useEffect, useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppResult,
  WorkspaceAppsApi,
} from "../../api/modules/workspaceApps";
import { apiErrorMessage } from "../../utils/apiError";
import type { BoardSpec } from "./boardSpec";

type Query = {
  id: string;
  page: { version: number };
  api?: WorkspaceAppsApi;
  active: boolean;
};
function useRows({ id, page, api, active }: Query, table: string) {
  const { t } = useTranslation();
  const [result, setResult] = useState<AppResult>();
  const [failure, setFailure] = useState("");
  const [refresh, reload] = useState(0);
  useEffect(() => {
    if (!api || !active) return;
    let disposed = false;
    let timer: number;
    async function read() {
      try {
        let batch = await api!.runtime(id, page.version, { op: "list", table });
        const rows = batch.rows.slice();
        while (batch.cursor && rows.length < 1000 && !disposed) {
          batch = await api!.runtime(id, page.version, {
            op: "list",
            table,
            after: batch.cursor,
          });
          rows.push(...batch.rows);
        }
        if (!disposed) {
          setResult({ ...batch, rows });
          setFailure("");
        }
      } catch (err) {
        if (!disposed) {
          setFailure(apiErrorMessage(err, t("workspaceApps.failed"), t));
          setResult(undefined);
        }
        return;
      }
      if (!disposed) timer = window.setTimeout(read, 10000);
    }
    void read();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [id, page.version, api, active, table, refresh, t]);
  return { result, failure, reload: () => reload((n) => n + 1) };
}

// Keep the original source immutable. A promoted record becomes an independent
// editable copy, matched across refreshes by its external business identifier.
export function useBoardRows(query: Query, board: BoardSpec) {
  const local = useRows(query, board.table);
  const enabled = (type: string) =>
    query.active &&
    !!query.page.version &&
    board.blocks.some((b) => b.type === type);
  const source = useRows({ ...query, active: enabled("Source") }, "source");
  const events = useRows({ ...query, active: enabled("Events") }, "events");
  const combined = useMemo(() => {
    const origins = new Map<string, { table: string; key: string }>();
    if (!local.result) return { origins, result: undefined };
    const rows = local.result.rows.slice();
    const keys = new Set(rows.map((row) => row.data.sourceKey));
    for (const [table, batch] of [
      ["source", source.result],
      ["events", events.result],
    ] as const) {
      for (const row of batch?.rows ?? []) {
        const { title, due, id } = row.data;
        if (
          typeof title !== "string" ||
          !title.trim() ||
          typeof due !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
          !Number.isFinite(Date.parse(due)) ||
          new Date(due).toISOString().slice(0, 10) !== due
        )
          continue;
        const key =
          table +
          ":" +
          (typeof id === "string" || typeof id === "number"
            ? id
            : table === "source"
            ? JSON.stringify([title, due])
            : row.id);
        if (keys.has(key)) continue;
        keys.add(key);
        origins.set(row.id, { table, key });
        rows.push(row);
      }
    }
    return { origins, result: { ...local.result, rows } };
  }, [local.result, source.result, events.result]);
  return { ...local, ...combined, feeds: { source, events } };
}
