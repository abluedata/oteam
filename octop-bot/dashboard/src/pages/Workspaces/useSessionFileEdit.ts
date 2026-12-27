import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { message } from "../../utils/antdMessage";
import { useTranslation } from "react-i18next";
import { workspacesApi } from "../../api/modules/workspaces";
import { isProbablyText } from "../Agent/Workspace/utils/fileKind";

interface Options {
  allowed: boolean;
  workspaceId?: string;
  path: string | null;
  fileText: string;
  onSaved: (content: string) => void;
  onDirtyChange?: (path: string, dirty: boolean) => void;
  openPaths?: Set<string>;
}

type Draft = { path: string; base: string; text: string };

function withoutBom(value: string) {
  return value.replace(/^\uFEFF/, "");
}

export function useSessionFileEdit({
  allowed,
  workspaceId,
  path,
  fileText,
  onSaved,
  onDirtyChange,
  openPaths,
}: Options) {
  const { t } = useTranslation();
  const key = JSON.stringify([workspaceId, path]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[key];
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const saving = pending.has(key);
  const active = useRef<{ key: string; onSaved: Options["onSaved"] } | null>(
    null,
  );
  useLayoutEffect(() => {
    active.current = { key, onSaved };
    return () => {
      active.current = null;
    };
  }, [key, onSaved]);

  // A confirmed tab close discards its draft, a tab switch keeps it.
  useLayoutEffect(() => {
    if (!openPaths) return;
    setDrafts((old) =>
      Object.fromEntries(
        Object.entries(old).filter(([, item]) => openPaths.has(item.path)),
      ),
    );
  }, [openPaths]);

  const canEdit = useMemo(
    () =>
      Boolean(
        allowed &&
          workspaceId &&
          path &&
          isProbablyText(path) &&
          !path.split(/[\\/]/).some((part) => part.startsWith(".")) &&
          new TextEncoder().encode(fileText).length <= 1024 * 1024,
      ),
    [allowed, workspaceId, path, fileText],
  );
  const dirty = canEdit && Boolean(draft);
  const text = dirty ? draft.text : withoutBom(fileText);

  function discard() {
    if (!path || !draft) return;
    setDrafts((old) => {
      const next = { ...old };
      delete next[key];
      return next;
    });
    onDirtyChange?.(path, false);
  }

  function change(value: string) {
    if (!path || !canEdit || saving) return;
    const base = draft?.base ?? fileText;
    if (value === withoutBom(base)) {
      discard();
      return;
    }
    setDrafts((old) => ({ ...old, [key]: { path, base, text: value } }));
    if (!draft) onDirtyChange?.(path, true);
  }

  const save = async () => {
    if (!dirty || !workspaceId || !path || saving) return;
    setPending((old) => new Set(old).add(key));
    try {
      const content = draft.base.startsWith("\uFEFF")
        ? "\uFEFF" + draft.text
        : draft.text;
      await workspacesApi.saveText(workspaceId, path, content, draft.base);
      discard();
      if (active.current?.key === key) active.current.onSaved(content);
      message.success(t("workspace.saved"));
    } catch (err: unknown) {
      message.error(
        (err as { status?: number })?.status === 409
          ? t("workspace.editConflict")
          : t("workspace.saveFailed"),
      );
    } finally {
      setPending((old) => {
        const next = new Set(old);
        next.delete(key);
        return next;
      });
    }
  };
  return { canEdit, dirty, text, change, discard, saving, save };
}
