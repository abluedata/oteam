import { LocalFileMenu } from "../../components/LocalFileMenu";
import { useMemo, useRef, useState } from "react";
import { Button, Input, Modal, Popconfirm, Tooltip, message } from "antd";
import { useTranslation } from "react-i18next";
import {
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldPlus,
  Trash2,
} from "lucide-react";
import {
  workspacesApi,
  type StandaloneWorkspaceItem,
} from "../../api/modules/workspaces";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { navAllowed } from "../../utils/permissions";
import { getDesktopBridge } from "../../utils/desktopBridge";
import styles from "./index.module.less";

function WorkspaceDelegation({
  workspace,
  onRefresh,
}: {
  workspace: StandaloneWorkspaceItem;
  onRefresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  async function toggle() {
    if (pending) return;
    setPending(true);
    try {
      await workspacesApi.setDelegation(workspace.id, !workspace.delegated);
      await onRefresh();
    } catch {
      message.error(
        t("workspaceDelegation.failed", "未能更新授权，请刷新工作区后重试。"),
      );
    } finally {
      setPending(false);
    }
  }
  const grant = t("workspaceDelegation.grant", "长期授权");
  const button = (
    <Button
      type="text"
      size="small"
      loading={pending}
      className={styles.delegation}
      data-delegated={workspace.delegated}
      icon={
        workspace.delegated ? (
          <ShieldCheck size={14} aria-hidden />
        ) : (
          <ShieldPlus size={14} aria-hidden />
        )
      }
      disabled={!workspace.delegated && !workspace.exists}
      onClick={(event) => {
        event.stopPropagation();
        if (workspace.delegated) void toggle();
      }}
    >
      {workspace.delegated
        ? t("workspaceDelegation.revoke", "已长期授权 · 撤回")
        : grant}
    </Button>
  );
  return workspace.delegated ? (
    button
  ) : (
    <Popconfirm
      title={t("workspaceDelegation.title", "允许后续任务使用「{{name}}」？", {
        name: workspace.name,
      })}
      description={t(
        "workspaceDelegation.detail",
        "你可以直接指定专家，也可以由小o分派。后续任务可使用这个工作区。每件任务使用独立副本，完成后合并文件的新增、修改和删除。冲突会保留原文件并向你报告。授权一直有效，直到你撤回。",
      )}
      styles={{
        root: { maxWidth: "min(350px, 90vw)", overflowWrap: "anywhere" },
      }}
      okText={grant}
      cancelText={t("workspaceDelegation.cancel", "取消")}
      onConfirm={toggle}
    >
      {button}
    </Popconfirm>
  );
}

interface WorkspaceListPaneProps {
  width: number;
  workspaces: StandaloneWorkspaceItem[];
  loading: boolean;
  selectedId: string;
  onSelect: (workspaceId: string) => void;
  onRefresh: () => Promise<unknown>;
  onAddWorkspace: (location: string, name?: string) => Promise<void>;
  onRemoveWorkspace: (workspaceId: string) => Promise<void>;
}

export default function WorkspaceListPane({
  width,
  workspaces,
  loading,
  selectedId,
  onSelect,
  onRefresh,
  onAddWorkspace,
  onRemoveWorkspace,
}: WorkspaceListPaneProps) {
  const user = useCurrentUser();
  const canDelegate = user && navAllowed(user, "octop-bot");
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [locationInput, setLocationInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const busy = useRef(false);
  const [removing, setRemoving] = useState<StandaloneWorkspaceItem | null>(
    null,
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workspaces;
    return workspaces.filter(
      (ws) =>
        ws.name.toLowerCase().includes(q) ||
        ws.display_path.toLowerCase().includes(q) ||
        ws.root_path.toLowerCase().includes(q),
    );
  }, [workspaces, query]);

  async function submit(operation: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setSubmitting(true);
    try {
      await operation();
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }

  async function add(location: string, name?: string) {
    try {
      await onAddWorkspace(location, name);
      setAddOpen(false);
    } catch {
      // The page reports the error. Keep the picked path and any edited name.
      setLocationInput(location);
      setAddOpen(true);
    }
  }

  function handlePickNativeOrModal() {
    return submit(async () => {
      setNameInput("");
      setLocationInput("");
      const bridge = getDesktopBridge();
      if (bridge?.openDirectoryPicker) {
        try {
          const picked = await bridge.openDirectoryPicker();
          if (picked) await add(picked);
          return;
        } catch {
          // The manual path dialog is also available when the native picker fails.
        }
      }
      setAddOpen(true);
    });
  }

  function handleConfirmAdd() {
    const location = locationInput.trim();
    if (!location) {
      message.warning("请输入本地文件夹路径");
      return;
    }
    void submit(() => add(location, nameInput.trim() || undefined));
  }

  function confirmRemove() {
    if (!removing) return;
    void submit(async () => {
      try {
        await onRemoveWorkspace(removing.id);
        setRemoving(null);
      } catch {
        // The page reports the error. Keep the confirmation available for retry.
      }
    });
  }

  return (
    <aside
      className={styles.listPane}
      style={{ width }}
      aria-label="工作区列表"
      data-testid="workspaces-list-pane"
    >
      <div className={styles.listHeader}>
        <div className={styles.listTitleWrap}>
          <h1 className={styles.listTitle}>工作区</h1>
          <div className={styles.listSub}>
            <span className={styles.localDot} aria-hidden />
            <span>本机</span>
          </div>
        </div>
        <div className={styles.headerActions}>
          <Tooltip title="刷新工作区列表">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="刷新工作区"
              onClick={onRefresh}
              disabled={loading}
            >
              <RefreshCw size={14} />
            </button>
          </Tooltip>
          <Tooltip title="添加工作区">
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="添加工作区"
              disabled={submitting}
              onClick={() => void handlePickNativeOrModal()}
            >
              <Plus size={15} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className={styles.searchWrap}>
        <label className={styles.searchInput}>
          <Search size={13} aria-hidden />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工作区"
            aria-label="搜索工作区"
          />
        </label>
      </div>

      <div className={styles.listScroll} role="listbox" aria-label="工作区">
        {filtered.map((ws) => {
          const active = ws.id === selectedId;
          return (
            <LocalFileMenu key={ws.id} path={ws.root_path} folder>
              <div
                role="option"
                aria-selected={active}
                className={`${styles.wsItem} ${
                  active ? styles.wsItemActive : ""
                }`}
                onClick={() => onSelect(ws.id)}
                onKeyDown={(e) => {
                  if (
                    e.target === e.currentTarget &&
                    (e.key === "Enter" || e.key === " ")
                  ) {
                    e.preventDefault();
                    onSelect(ws.id);
                  }
                }}
                tabIndex={0}
                data-testid={`workspace-item-${ws.id}`}
              >
                <span className={styles.wsItemIcon} aria-hidden>
                  {active ? <FolderOpen size={14} /> : <Folder size={14} />}
                </span>
                <span className={styles.wsItemMeta}>
                  <span className={styles.wsItemName} title={ws.name}>
                    {ws.name}
                  </span>
                  <span
                    className={styles.wsItemPath}
                    title={ws.root_path || ws.display_path}
                  >
                    {ws.display_path || ws.root_path}
                  </span>
                  {canDelegate && ws.can_delegate && (
                    <WorkspaceDelegation workspace={ws} onRefresh={onRefresh} />
                  )}
                </span>
                {ws.can_remove && (
                  <Tooltip title="从工作区列表移除（不删除磁盘文件）">
                    <button
                      type="button"
                      className={styles.wsItemRemove}
                      aria-label={`移除工作区 ${ws.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!submitting) setRemoving(ws);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </Tooltip>
                )}
              </div>
            </LocalFileMenu>
          );
        })}
        {!loading && filtered.length === 0 && (
          <div
            style={{
              padding: "24px 12px",
              textAlign: "center",
              fontSize: 12,
              color: "var(--ws-ink-3)",
            }}
          >
            没有匹配的工作区
          </div>
        )}
      </div>

      <div className={styles.listFooter}>
        <button
          type="button"
          className={styles.footerActionBtn}
          onClick={() => void handlePickNativeOrModal()}
          disabled={submitting}
        >
          <FolderPlus size={14} />
          <span>添加工作区</span>
        </button>
      </div>

      <Modal
        title="移除工作区"
        open={Boolean(removing)}
        onCancel={() => !submitting && setRemoving(null)}
        onOk={confirmRemove}
        okButtonProps={{ danger: true }}
        confirmLoading={submitting}
        okText="确认移除"
        cancelText="取消"
      >
        确认从工作区列表移除「{removing?.name}」？此操作不会删除磁盘文件。
      </Modal>
      <Modal
        title="添加本地工作区"
        open={addOpen}
        onCancel={() => !submitting && setAddOpen(false)}
        onOk={handleConfirmAdd}
        confirmLoading={submitting}
        okText="添加"
        cancelText="取消"
        destroyOnHidden
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>
              本地文件夹路径
            </div>
            <Input
              disabled={submitting}
              value={locationInput}
              onChange={(e) => setLocationInput(e.target.value)}
              placeholder="例如 D:\workspace\agent\ai-team 或 /Users/name/project"
              onPressEnter={(event) =>
                !event.nativeEvent.isComposing && handleConfirmAdd()
              }
            />
          </div>
          <div>
            <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>
              显示名称（可选）
            </div>
            <Input
              disabled={submitting}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="留空则自动使用目录名"
              onPressEnter={(event) =>
                !event.nativeEvent.isComposing && handleConfirmAdd()
              }
            />
          </div>
          {getDesktopBridge()?.openDirectoryPicker && (
            <Button
              size="small"
              disabled={submitting}
              onClick={() =>
                void submit(async () => {
                  try {
                    const picked =
                      await getDesktopBridge()?.openDirectoryPicker();
                    if (picked) setLocationInput(picked);
                  } catch {
                    message.error("无法选择目录，请手动输入路径");
                  }
                })
              }
            >
              通过系统窗口选择目录…
            </Button>
          )}
        </div>
      </Modal>
    </aside>
  );
}
