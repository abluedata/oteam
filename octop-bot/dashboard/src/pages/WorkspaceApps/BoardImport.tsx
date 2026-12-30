import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type {
  AppRecord,
  AppResult,
  BoardEntryData,
} from "../../api/modules/workspaceApps";
import { useEntryDialog, type EntryActions } from "./BoardEntry";
import controls from "./viewer.module.less";
import styles from "./business.module.less";
import paste from "./BoardImport.module.less";

function parseDay(input: string) {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(input);
  if (!match || match[1] === "0000") return "";
  const day = [
    match[1],
    match[2].padStart(2, "0"),
    match[3].padStart(2, "0"),
  ].join("-");
  const parsed = Date.parse(day);
  return Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === day
    ? day
    : "";
}

function preview(
  raw: string,
  label: string,
  result: AppResult,
  remaining: number,
  t: TFunction,
) {
  const records: BoardEntryData[] = [];
  const problems: string[] = [];
  let skipped = 0;
  const invalid = (n: number, key: string) =>
    problems.push(
      t("workspaceApps.paste.row", {
        row: n,
        reason: t("workspaceApps.paste." + key),
      }),
    );
  if (raw.length > 100000)
    return { records, skipped, problems: [t("workspaceApps.paste.limit")] };
  const lines = raw.split(/\r\n?|\n/);
  const known = new Set(
    result.rows.map(({ data }) =>
      JSON.stringify([data.title, data.owner ?? "", data.due]),
    ),
  );
  let count = 0;
  let first = true;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const cells = line.split("\t").map((cell) => cell.trim());
    const [title, owner, day, status = ""] = cells;
    if (
      first &&
      [
        label.toLowerCase(),
        "名称",
        "合同名称",
        "contract name",
        "name",
        "title",
      ].includes(title.toLowerCase()) &&
      /^(负责人|owner)$/i.test(owner) &&
      /^(到期日|到期日期|due|due date)$/i.test(day) &&
      (cells.length === 3 ||
        (cells.length === 4 && /^(状态|完成状态|done|status)$/i.test(status)))
    ) {
      first = false;
      continue;
    }
    first = false;
    count++;
    if (count > 200)
      return {
        records: [],
        skipped: 0,
        problems: [t("workspaceApps.paste.limit")],
      };
    if (cells.length < 3 || cells.length > 4) {
      invalid(index + 1, "columns");
      continue;
    }
    if (
      !title ||
      title.length > 140 ||
      owner.length > 80 ||
      line.includes("\0")
    ) {
      invalid(index + 1, "length");
      continue;
    }
    const due = parseDay(day);
    if (!due) {
      invalid(index + 1, "date");
      continue;
    }
    const done = /^(已完成|完成|是|done|completed|true|1)$/i.test(status);
    if (
      !done &&
      !/^(待处理|未完成|已逾期|否|open|overdue|pending|false|0)?$/i.test(status)
    ) {
      invalid(index + 1, "status");
      continue;
    }
    const key = JSON.stringify([title, owner, due]);
    if (known.has(key)) {
      skipped++;
      continue;
    }
    known.add(key);
    records.push({ title, owner, due, done });
  }
  if (records.length > remaining)
    problems.push(t("workspaceApps.paste.capacity", { count: remaining }));
  return { records, skipped, problems };
}

export function BoardImport(
  props: EntryActions & {
    result: AppResult;
    feeds?: ReadonlyMap<string, AppRecord[]>;
    draft: boolean;
    remaining: number;
  },
) {
  const {
    label,
    result,
    feeds,
    table,
    busy,
    warning,
    writable,
    onSave,
    onReset,
    error,
    remaining,
    draft,
  } = props;
  const { t } = useTranslation();
  const [{ raw, reviewed }, setInput] = useState({ raw: "", reviewed: "[]" });
  const { dialog, close } = useEntryDialog(!!raw, props);
  const { records, skipped, problems } = useMemo(
    () => preview(raw, label, result, remaining, t),
    [raw, label, result, remaining, t],
  );
  // An incoming edit can swap two candidates while leaving the count unchanged.
  // Recheck only when the actual proposed writes differ from what was previewed.
  const changed = JSON.stringify(records) !== reviewed;
  function refreshPreview(value: string) {
    const next = preview(value, label, result, remaining, t);
    setInput({ raw: value, reviewed: JSON.stringify(next.records) });
    onReset();
  }
  const stamps = result.changes?.stamps;
  const stamp = stamps?.[table];
  const disabled =
    changed || !!problems.length || !records.length || busy || !writable;
  const heading = t("workspaceApps.paste.title");
  return (
    <dialog
      ref={dialog}
      className={styles.entry + " " + paste.sheet}
      aria-label={heading}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled)
            onSave({
              op: "import",
              table,
              stamp: typeof stamp === "string" ? stamp : "",
              feed_stamps: {
                ...(feeds?.has("source") && { source: stamps?.source ?? "" }),
                ...(feeds?.has("events") && { events: stamps?.events ?? "" }),
              },
              records,
            });
        }}
      >
        <h2>{heading}</h2>
        {warning}
        <p>{t("workspaceApps.paste.hint", { label })}</p>
        <label>
          {t("workspaceApps.paste.content")}
          <textarea
            rows={4}
            autoFocus
            value={raw}
            spellCheck={false}
            disabled={busy}
            placeholder={t("workspaceApps.paste.sample", { label })}
            onChange={(e) => refreshPreview(e.target.value)}
          />
        </label>
        {!!problems.length && (
          <div role="alert" className={paste.errors}>
            {problems.map((problem) => (
              <div key={problem}>{problem}</div>
            ))}
          </div>
        )}
        {changed && !warning && (
          <div className={paste.recheck} role="alert">
            {t("workspaceApps.paste.changed")}
            <button
              type="button"
              disabled={busy}
              className={controls.secondary}
              onClick={() => refreshPreview(raw)}
            >
              {t("workspaceApps.paste.recheck")}
            </button>
          </div>
        )}
        {!changed && !!skipped && (
          <p className={paste.skipped}>
            {t("workspaceApps.paste.skipped", { count: skipped })}
          </p>
        )}
        {!changed && !!records.length && (
          <div className={paste.preview} tabIndex={0}>
            <table aria-label={t("workspaceApps.paste.preview")}>
              <thead>
                <tr>
                  <th>{label}</th>
                  <th>{t("workspaceApps.board.owner")}</th>
                  <th>{t("workspaceApps.board.due")}</th>
                  <th>{t("workspaceApps.paste.state")}</th>
                </tr>
              </thead>
              <tbody>
                {records.map((r, i) => (
                  <tr key={i}>
                    <td>{r.title}</td>
                    <td>{r.owner || "—"}</td>
                    <td>{r.due}</td>
                    <td>
                      {t(
                        r.done
                          ? "workspaceApps.board.done"
                          : "workspaceApps.paste.open",
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {error && !changed && (
          <div role="alert" className={paste.errors}>
            {error}
          </div>
        )}
        <p className={paste.scope}>
          {t(
            draft ? "workspaceApps.board.draft" : "workspaceApps.board.shared",
          )}
        </p>
        <div className={controls.footer}>
          <button
            type="button"
            className={controls.secondary}
            onClick={close}
            disabled={busy}
          >
            {t("workspaceApps.cancel")}
          </button>
          <button className={controls.primary} disabled={disabled}>
            {t("workspaceApps.paste.confirm", { count: records.length })}
          </button>
        </div>
      </form>
    </dialog>
  );
}
