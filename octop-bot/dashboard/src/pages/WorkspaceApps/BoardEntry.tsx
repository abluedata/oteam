import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  appRequestId,
  type AppOperation,
  type AppRecord,
  type AppRowData,
} from "../../api/modules/workspaceApps";
import styles from "./business.module.less";
import controls from "./viewer.module.less";

type Field = "title" | "owner" | "due";

export interface RecoveredInsert {
  id: string;
  missing: boolean;
  original: AppRowData;
  edited: AppRowData;
}
function edits(recovery?: RecoveredInsert) {
  const changes: Partial<Record<Field, string>> = {};
  if (recovery) {
    const before = values(recovery.original);
    const after = values(recovery.edited);
    for (const field of ["title", "owner", "due"] as const) {
      if (after[field] !== before[field]) changes[field] = after[field];
    }
  }
  return changes;
}
function values(data?: AppRowData) {
  const read = (key: Field) =>
    typeof data?.[key] === "string" ? data[key] : "";
  return { title: read("title"), owner: read("owner"), due: read("due") };
}
export interface EntryActions {
  table: string;
  label: string;
  busy: boolean;
  writable: boolean;
  warning?: ReactNode;
  error: string;
  onSave: (action: AppOperation) => void;
  onClose: () => void;
  onDirty?: (dirty: boolean) => void;
  onReset: () => void;
}

export function useEntryDialog(
  dirty: boolean,
  {
    busy,
    onClose,
    onDirty,
  }: Pick<EntryActions, "busy" | "onClose" | "onDirty">,
) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const close = () => {
    if (!busy && (!dirty || window.confirm(t("workspaceApps.discard"))))
      onClose();
  };
  return { dialog, close };
}

export function BoardEntry({
  row,
  latest,
  recovery,
  table,
  label,
  busy,
  writable,
  warning,
  error,
  onSave,
  onClose,
  onDirty,
  onReset,
}: EntryActions & {
  row: AppRecord | null;
  latest?: AppRecord;
  recovery?: RecoveredInsert;
}) {
  const { t } = useTranslation();
  const [base, setBase] = useState(row);
  const [changes, setChanges] = useState(() => edits(recovery));
  // Reconciliation remounts this form. An explicit new record needs its
  // own identity so stale edits of the removed record cannot overwrite it.
  const [token] = useState(appRequestId);
  const dirty = !!recovery?.missing || Object.keys(changes).length > 0;
  const recovered = !!recovery && !base;
  const waiting = recovered && !recovery.missing && !latest;
  const changed = recovered || (base && latest?.revision !== base.revision);
  const current = values((latest ?? base)?.data ?? recovery?.original);
  const { title, owner, due } = { ...current, ...changes };
  const heading = t(
    row || (recovery && !recovery.missing)
      ? "workspaceApps.board.edit"
      : "workspaceApps.board.add",
  );
  const disabled = busy || !writable || !title.trim() || !due || waiting;
  const { dialog, close } = useEntryDialog(dirty, { busy, onClose, onDirty });

  function edit(key: Field, value: string) {
    const fields = { ...changes, [key]: value };
    if (value === current[key]) delete fields[key];
    setChanges(fields);
    onReset();
  }
  function submit() {
    if (disabled) return;
    const data = {
      ...latest?.data,
      title: title.trim(),
      owner: owner.trim(),
      due,
      done: latest?.data.done === true,
    };
    onSave(
      latest
        ? {
            op: "update",
            table,
            id: latest.id,
            revision: latest.revision,
            data,
          }
        : { op: "insert", table, request_id: token, data },
    );
  }
  return (
    <dialog
      className={styles.entry}
      ref={dialog}
      aria-label={heading}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!changed) submit();
        }}
      >
        <h2>{heading}</h2>
        {warning}
        {changed && (
          <div className={styles.conflict} role="alert">
            {latest ? (
              <>
                <strong>
                  {t(
                    recovered
                      ? "workspaceApps.board.recovered"
                      : "workspaceApps.board.conflict",
                  )}
                </strong>
                <p>
                  {t("workspaceApps.board.latest", {
                    title: current.title,
                    owner: current.owner || "—",
                    due: current.due,
                    status: t(
                      latest.data.done === true
                        ? "workspaceApps.board.done"
                        : "workspaceApps.board.unfinished",
                    ),
                  })}
                </p>
                <p>{t("workspaceApps.board.merge")}</p>
                <button
                  type="button"
                  className={controls.link}
                  disabled={busy}
                  onClick={() => {
                    setBase(latest);
                    setChanges({});
                    onReset();
                  }}
                >
                  {t("workspaceApps.board.useLatest")}
                </button>
              </>
            ) : (
              t(
                waiting
                  ? "workspaceApps.board.waitForRecord"
                  : recovery?.missing
                  ? "workspaceApps.board.missingRetry"
                  : "workspaceApps.board.deleted",
              )
            )}
          </div>
        )}
        <label>
          {label}
          <input
            autoFocus
            required
            disabled={busy}
            maxLength={140}
            value={title}
            onChange={(e) => edit("title", e.target.value)}
          />
        </label>
        <div className={styles.fields}>
          <label>
            {t("workspaceApps.board.owner")}
            <input
              maxLength={80}
              disabled={busy}
              value={owner}
              onChange={(e) => edit("owner", e.target.value)}
            />
          </label>
          <label>
            {t("workspaceApps.board.due")}
            <input
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              required
              disabled={busy}
              value={due}
              onChange={(e) => edit("due", e.target.value)}
            />
          </label>
        </div>
        {error && (!changed || error !== t("workspaceApps.board.outdated")) && (
          <div className={controls.error} role="alert">
            {error}
          </div>
        )}
        <div className={controls.footer}>
          <button
            type="button"
            disabled={busy}
            onClick={close}
            className={controls.secondary}
          >
            {t("workspaceApps.cancel")}
          </button>
          {changed ? (
            <button
              type="button"
              disabled={disabled}
              className={controls.primary}
              onClick={(e) => {
                if (e.currentTarget.form?.reportValidity()) submit();
              }}
            >
              {t(
                latest || waiting
                  ? "workspaceApps.board.keepEdits"
                  : "workspaceApps.board.saveAsNew",
              )}
            </button>
          ) : (
            <button
              type="submit"
              disabled={disabled}
              className={controls.primary}
            >
              {t("workspaceApps.board.save")}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
