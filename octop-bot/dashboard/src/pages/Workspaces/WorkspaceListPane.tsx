import { useMemo, useState } from "react";
import { Button, Input, Modal, Tooltip, message } from "antd";
import {
  Folder,
  FolderOpen,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type { StandaloneWorkspaceItem } from "../../api/modules/workspaces";
import { getDesktopBridge } from "../../utils/desktopBridge";
import styles from "./index.module.less";

interface WorkspaceListPaneProps {
  width: number;
  workspaces: StandaloneWorkspaceItem[];
  loading: boolean;
  selectedId: string;
  onSelect: (workspaceId: string) => void;
  onRefresh: () => void;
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
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [locationInput, setLocationInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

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

  const handlePickNativeOrModal = async () => {
    const bridge = getDesktopBridge();
    if (bridge?.openDirectoryPicker) {
      try {
        const picked = await bridge.openDirectoryPicker();
        if (!picked) return;
        setSubmitting(true);
        try {
          await onAddWorkspace(picked);
        } finally {
          setSubmitting(false);
        }
        return;
      } catch {
        // Fall through to manual path modal if native picker fails.
      }
    }
    setLocationInput("");
    setNameInput("");
    setAddOpen(true);
  };

  const handleConfirmAdd = async () => {
    const loc = locationInput.trim();
    if (!loc) {
      message.warning("请输入本地文件夹路径");
      return;
    }
    setSubmitting(true);
    try {
      await onAddWorkspace(loc, nameInput.trim() || undefined);
      setAddOpen(false);
      setLocationInput("");
      setNameInput("");
    } finally {
      setSubmitting(false);
    }
  };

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
            <div
              key={ws.id}
              role="option"
              aria-selected={active}
              className={`${styles.wsItem} ${active ? styles.wsItemActive : ""}`}
              onClick={() => onSelect(ws.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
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
              </span>
              {ws.can_remove && (
                <Tooltip title="从工作区列表移除（不删除磁盘文件）">
                  <button
                    type="button"
                    className={styles.wsItemRemove}
                    aria-label={`移除工作区 ${ws.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onRemoveWorkspace(ws.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </Tooltip>
              )}
            </div>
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
        title="添加本地工作区"
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        onOk={() => void handleConfirmAdd()}
        confirmLoading={submitting}
        okText="添加"
        cancelText="取消"
        destroyOnClose
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div>
            <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>
              本地文件夹路径
            </div>
            <Input
              value={locationInput}
              onChange={(e) => setLocationInput(e.target.value)}
              placeholder="例如 D:\workspace\agent\ai-team 或 /Users/name/project"
              onPressEnter={() => void handleConfirmAdd()}
            />
          </div>
          <div>
            <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>
              显示名称（可选）
            </div>
            <Input
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="留空则自动使用目录名"
              onPressEnter={() => void handleConfirmAdd()}
            />
          </div>
          {getDesktopBridge()?.openDirectoryPicker && (
            <Button
              size="small"
              onClick={async () => {
                const picked = await getDesktopBridge()?.openDirectoryPicker();
                if (picked) setLocationInput(picked);
              }}
            >
              通过系统窗口选择目录…
            </Button>
          )}
        </div>
      </Modal>
    </aside>
  );
}
