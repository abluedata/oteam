import { useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { message } from "antd";
import { useTranslation } from "react-i18next";
import { workspacesApi } from "../../api/modules/workspaces";
import { isProbablyText } from "../Agent/Workspace/utils/fileKind";

interface Options {
  allowed: boolean;
  workspaceId?: string;
  path: string | null;
  fileText: string;
  onSaved: () => void;
}

export function useSessionFileEdit({
  allowed,
  workspaceId,
  path,
  fileText,
  onSaved,
}: Options) {
  const { t } = useTranslation();
  type Draft = { base: string; text: string };
  const key = JSON.stringify([workspaceId, path]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = drafts[key] ?? null;
  const setDraft = (action: SetStateAction<Draft | null>) => {
    setDrafts((old) => {
      const next =
        typeof action === "function" ? action(old[key] ?? null) : action;
      if (next) return { ...old, [key]: next };
      if (!old[key]) return old;
      const copy = { ...old };
      delete copy[key];
      return copy;
    });
  };
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const saving = pending.has(key);
  const scopeRef = useRef(0);
  useLayoutEffect(() => {
    return () => {
      scopeRef.current += 1;
    };
  }, [key]);
  const canEdit = Boolean(
    allowed &&
      workspaceId &&
      path &&
      isProbablyText(path) &&
      !path.split("/").some((part) => part.startsWith(".")) &&
      new TextEncoder().encode(fileText).length <= 1024 * 1024,
  );
  const editing = canEdit && draft !== null;
  const save = async () => {
    if (!editing || !draft || !workspaceId || !path || saving) return;
    const scope = scopeRef.current;
    setPending((old) => new Set(old).add(key));
    try {
      const content = draft.base.startsWith("\uFEFF")
        ? "\uFEFF" + draft.text
        : draft.text;
      await workspacesApi.saveText(workspaceId, path, content, draft.base);
      setDraft(null);
      if (scope === scopeRef.current) {
        onSaved();
      }
      message.success(t("workspace.saved"));
    } catch (err: unknown) {
      if (scope === scopeRef.current) {
        message.error(
          (err as { status?: number })?.status === 409
            ? t("workspace.editConflict")
            : t("workspace.saveFailed"),
        );
      }
    } finally {
      setPending((old) => {
        const next = new Set(old);
        next.delete(key);
        return next;
      });
    }
  };
  return { canEdit, editing, draft, setDraft, saving, save };
}
