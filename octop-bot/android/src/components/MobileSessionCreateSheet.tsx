import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  LocalSessionProvider,
  LocalSessionsOverview,
  LocalSessionSummary,
  MobileV1Api,
} from "../api/mobileV1Api";
import shellStyles from "./MobileShell.module.less";
import extra from "./MobileV1Extra.module.less";

export interface SessionStart {
  workspaceId: string;
  prompt: string;
}

// Android's local-session transport can start external engines directly.
// Oteam threads receive their first message over the dashboard chat socket.
export function appEngines(overview: LocalSessionsOverview) {
  return overview.engines.filter(
    (e) => e.available && e.can_create && e.provider !== "oteam",
  );
}

export function MobileSessionCreateSheet({
  api,
  overview,
  start,
  onClose,
  onCreated,
}: {
  api: MobileV1Api;
  overview: LocalSessionsOverview | null;
  start: SessionStart;
  onClose: () => void;
  onCreated: (session: LocalSessionSummary) => void;
}) {
  const { t } = useTranslation();
  const fromApp = !!start.prompt;
  const available = (overview?.engines ?? []).filter(
    (e) => e.available && e.can_create,
  );
  const engines =
    fromApp && overview
      ? appEngines(overview)
      : available.length
      ? available
      : overview?.engines ?? [];
  const [newWsId, setNewWsId] = useState(start.workspaceId);
  const [newProvider, setNewProvider] = useState<LocalSessionProvider>(
    engines[0]?.provider ?? "oteam",
  );
  const [newPrompt, setNewPrompt] = useState(start.prompt);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const needsScope =
    fromApp &&
    (newProvider === "codex" || newProvider === "pi") &&
    !overview?.selected_workspace_ids?.includes(newWsId);
  const handleCreate = async () => {
    if (
      !newWsId ||
      creating ||
      needsScope ||
      (!newPrompt.trim() && newProvider !== "oteam")
    )
      return;
    setCreating(true);
    setError("");
    try {
      const accepted = await api.createLocalSession({
        provider: newProvider,
        workspace_id: newWsId,
        prompt: newPrompt.trim(),
      });
      onCreated(accepted.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "新建会话失败");
      setCreating(false);
    }
  };
  return (
    <div className={shellStyles.sheetBackdrop} onClick={() => onClose()}>
      <section
        className={shellStyles.moreSheet}
        aria-label="新建工作区会话"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={shellStyles.sheetHeader}>
          <strong>新建会话</strong>
          <button
            type="button"
            className={shellStyles.sheetAction}
            onClick={() => onClose()}
          >
            取消
          </button>
        </div>
        <div className={extra.publishForm}>
          <label className={extra.publishField}>
            <span>工作区</span>
            <select
              disabled={fromApp}
              value={newWsId}
              onChange={(e) => setNewWsId(e.target.value)}
            >
              {(overview?.workspaces ?? []).map((ws) => (
                <option key={ws.workspace_id} value={ws.workspace_id}>
                  {ws.workspace_name}
                </option>
              ))}
            </select>
          </label>
          <label className={extra.publishField}>
            <span>智能体引擎</span>
            <select
              value={newProvider}
              onChange={(e) =>
                setNewProvider(e.target.value as LocalSessionProvider)
              }
            >
              {engines.map((eng) => (
                <option key={eng.provider} value={eng.provider}>
                  {eng.label}
                  {eng.default_model ? ` · ${eng.default_model}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={extra.publishField}>
            <span>首条消息</span>
            <textarea
              rows={3}
              placeholder="输入要让智能体处理的问题或改动…"
              value={newPrompt}
              onChange={(e) => setNewPrompt(e.target.value)}
            />
          </label>
          {needsScope && (
            <p role="status">{t("workspaceApps.mobileScopeHint")}</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            className={extra.primarySmallBtn}
            disabled={
              creating ||
              needsScope ||
              !engines.length ||
              (!newPrompt.trim() && newProvider !== "oteam")
            }
            onClick={() => void handleCreate()}
            style={{ justifyContent: "center", height: 42, fontSize: 14 }}
          >
            {creating ? "正在启动会话…" : "开始会话"}
          </button>
        </div>
      </section>
    </div>
  );
}
