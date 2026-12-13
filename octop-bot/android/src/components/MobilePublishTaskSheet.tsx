import { useEffect, useState } from "react";
import { Info } from "lucide-react";
import type {
  MobileV1Api,
  StandaloneWorkspaceItem,
} from "../api/mobileV1Api";
import shellStyles from "./MobileShell.module.less";
import extra from "./MobileV1Extra.module.less";

interface MobilePublishTaskSheetProps {
  open: boolean;
  v1Api?: MobileV1Api;
  onClose: () => void;
  onPublished: (targetId: string) => void;
}

export function MobilePublishTaskSheet({
  open,
  v1Api,
  onClose,
  onPublished,
}: MobilePublishTaskSheetProps) {
  const [goal, setGoal] = useState("");
  const [visibility, setVisibility] = useState<"private" | "workspace">(
    "workspace",
  );
  const [prototypeFirst, setPrototypeFirst] = useState(true);
  const [workspaces, setWorkspaces] = useState<StandaloneWorkspaceItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [perms, setPerms] = useState<Record<string, "read" | "write">>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !v1Api) return;
    setError("");
    void v1Api
      .listWorkspaces()
      .then((res) =>
        setWorkspaces((res.items ?? []).filter((w) => w.id !== "default")),
      )
      .catch(() => setWorkspaces([]));
  }, [open, v1Api]);

  if (!open) return null;

  const toggleSource = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async () => {
    if (!v1Api || !goal.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await v1Api.publishControlledGoal({
        goal: goal.trim(),
        sourceIds: selectedIds,
        sourcePermissions: perms,
        visibility,
        prototypeFirst,
      });
      setGoal("");
      setSelectedIds([]);
      setPerms({});
      onPublished(res.target_id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "发布任务失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={shellStyles.sheetBackdrop} onClick={onClose}>
      <section
        className={shellStyles.moreSheet}
        aria-label="发布受控任务"
        data-testid="mobile-publish-task-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={shellStyles.sheetHeader}>
          <strong>发布任务（受控执行）</strong>
          <button
            type="button"
            className={shellStyles.sheetAction}
            onClick={onClose}
          >
            取消
          </button>
        </div>

        {!v1Api ? (
          <div className={extra.noticeBanner}>
            <Info size={16} />
            <span>请使用账号登录关联电脑端后，即可在手机直接发布受控任务并按仓授权。</span>
          </div>
        ) : (
          <div className={extra.publishForm}>
            {error && <div className={extra.errorBanner}>{error}</div>}

            <label className={extra.publishField}>
              <span>任务目标</span>
              <textarea
                rows={3}
                placeholder="描述要完成的研发或协作目标…"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>

            <div className={extra.chipRow} style={{ justifyContent: "space-between" }}>
              <span style={{ fontSize: 12.5, opacity: 0.75 }}>可见范围</span>
              <div className={extra.segGroup}>
                <button
                  type="button"
                  data-active={visibility === "workspace" || undefined}
                  onClick={() => setVisibility("workspace")}
                >
                  工作区
                </button>
                <button
                  type="button"
                  data-active={visibility === "private" || undefined}
                  onClick={() => setVisibility("private")}
                >
                  仅自己
                </button>
              </div>
            </div>

            <div className={extra.chipRow} style={{ justifyContent: "space-between" }}>
              <span style={{ fontSize: 12.5, opacity: 0.75 }}>先确认原型再动手</span>
              <div className={extra.segGroup}>
                <button
                  type="button"
                  data-active={prototypeFirst || undefined}
                  onClick={() => setPrototypeFirst(true)}
                >
                  开启
                </button>
                <button
                  type="button"
                  data-active={!prototypeFirst || undefined}
                  onClick={() => setPrototypeFirst(false)}
                >
                  关闭
                </button>
              </div>
            </div>

            {workspaces.length > 0 && (
              <div className={extra.publishField}>
                <span>关联代码仓与按仓权限（默认只读）</span>
                {workspaces.map((ws) => {
                  const checked = selectedIds.includes(ws.id);
                  const canWrite = ws.kind === "local_dir";
                  const mode = perms[ws.id] ?? "read";
                  return (
                    <div key={ws.id} className={extra.repoPermRow}>
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 8,
                          flex: 1,
                          minWidth: 0,
                          color: "var(--ot-ink)",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSource(ws.id)}
                        />
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: 13,
                          }}
                        >
                          {ws.name}
                        </span>
                      </label>
                      {checked && (
                        <div className={extra.segGroup}>
                          <button
                            type="button"
                            data-active={mode === "read" || undefined}
                            onClick={() =>
                              setPerms((p) => ({ ...p, [ws.id]: "read" }))
                            }
                          >
                            只读
                          </button>
                          <button
                            type="button"
                            disabled={!canWrite}
                            title={
                              canWrite ? undefined : "仅本地目录可设为可写"
                            }
                            data-active={mode === "write" || undefined}
                            onClick={() =>
                              setPerms((p) => ({ ...p, [ws.id]: "write" }))
                            }
                          >
                            可写
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              className={extra.primarySmallBtn}
              disabled={busy || !goal.trim()}
              onClick={() => void handleSubmit()}
              style={{ justifyContent: "center", height: 42, fontSize: 14 }}
            >
              {busy ? "正在发布…" : "发布受控任务"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
