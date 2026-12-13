import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Empty, Input, Modal, Space, Typography } from "antd";
import type { InputRef } from "antd";
import {
  Columns2,
  Folder,
  GitBranch,
  MessageSquare,
  Plus,
  Search,
} from "lucide-react";
import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import { formatRelativeAge } from "./SessionProviderBadge";

interface Props {
  open: boolean;
  sessions: LocalSessionSummary[];
  workspaces: LocalSessionWorkspaceGroup[];
  canSplit: boolean;
  onClose: () => void;
  onSelectSession: (
    session: LocalSessionSummary,
    options?: { split?: boolean },
  ) => void;
  onCreateInWorkspace: (
    workspaceId: string,
    options?: { split?: boolean },
  ) => void;
}

type QuickEntry =
  | { kind: "session"; id: string; session: LocalSessionSummary }
  | { kind: "workspace"; id: string; workspace: LocalSessionWorkspaceGroup };

export function SessionQuickSwitcherModal({
  open,
  sessions,
  workspaces,
  canSplit,
  onClose,
  onSelectSession,
  onCreateInWorkspace,
}: Props) {
  const { t } = useTranslation();
  const inputRef = useRef<InputRef | null>(null);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  const q = query.trim().toLowerCase();

  const entries = useMemo<QuickEntry[]>(() => {
    const matchedSessions = sessions
      .filter((s) => {
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          s.workspace_name.toLowerCase().includes(q) ||
          (s.branch ?? "").toLowerCase().includes(q) ||
          s.model.toLowerCase().includes(q) ||
          s.provider_label.toLowerCase().includes(q) ||
          s.preview.toLowerCase().includes(q)
        );
      })
      .slice(0, 12)
      .map<QuickEntry>((session) => ({
        kind: "session",
        id: `s:${session.session_key}`,
        session,
      }));

    const matchedWorkspaces = workspaces
      .filter((w) => {
        if (!q) return true;
        return (
          w.workspace_name.toLowerCase().includes(q) ||
          w.workspace_path.toLowerCase().includes(q) ||
          (w.branch ?? "").toLowerCase().includes(q)
        );
      })
      .slice(0, 8)
      .map<QuickEntry>((workspace) => ({
        kind: "workspace",
        id: `w:${workspace.workspace_id}`,
        workspace,
      }));

    return [...matchedSessions, ...matchedWorkspaces];
  }, [q, sessions, workspaces]);

  useEffect(() => {
    setActiveIndex((prev) =>
      entries.length === 0 ? 0 : Math.min(prev, entries.length - 1),
    );
  }, [entries.length]);

  useEffect(() => {
    const active = entries[activeIndex];
    if (!active) return;
    itemRefs.current[active.id]?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, entries]);

  const activate = (entry: QuickEntry, split: boolean) => {
    if (entry.kind === "session") {
      onSelectSession(entry.session, { split: canSplit && split });
    } else {
      onCreateInWorkspace(entry.workspace.workspace_id, {
        split: canSplit && split,
      });
    }
    onClose();
  };

  const sessionCount = entries.filter((e) => e.kind === "session").length;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={560}
      styles={{ body: { padding: 12 } }}
      destroyOnClose
    >
      <div data-testid="sessions-quick-switcher">
        <Input
          ref={inputRef}
          prefix={<Search size={14} style={{ opacity: 0.6 }} />}
          allowClear
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              if (entries.length > 0) {
                setActiveIndex((prev) => (prev + 1) % entries.length);
              }
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              if (entries.length > 0) {
                setActiveIndex(
                  (prev) => (prev - 1 + entries.length) % entries.length,
                );
              }
            } else if (e.key === "Enter" && entries[activeIndex]) {
              e.preventDefault();
              activate(entries[activeIndex], Boolean(e.ctrlKey || e.metaKey));
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
          data-testid="quick-switcher-input"
          placeholder={
            canSplit
              ? t(
                  "workspaceSessions.quickSwitcherPlaceholder",
                  "搜索会话或工作区（Enter 打开，Ctrl+Enter 分屏）",
                )
              : t(
                  "workspaceSessions.quickSwitcherPlaceholderNoSplit",
                  "搜索会话或工作区（Enter 打开）",
                )
          }
        />

        <div
          style={{
            marginTop: 10,
            maxHeight: 380,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {entries.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t(
                "workspaceSessions.emptySearch",
                "未找到匹配的工作区或会话",
              )}
            />
          ) : (
            entries.map((entry, idx) => {
              const selected = idx === activeIndex;
              const showSessionHeader = idx === 0 && entry.kind === "session";
              const showWorkspaceHeader =
                entry.kind === "workspace" && idx === sessionCount;

              return (
                <div key={entry.id}>
                  {showSessionHeader && (
                    <Typography.Text
                      type="secondary"
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        display: "block",
                        padding: "4px 6px",
                      }}
                    >
                      {t("nav.sessions", "会话")}
                    </Typography.Text>
                  )}
                  {showWorkspaceHeader && (
                    <Typography.Text
                      type="secondary"
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        display: "block",
                        padding: "8px 6px 4px",
                      }}
                    >
                      {t("workspaceSessions.workspacesSection", "工作区")}
                    </Typography.Text>
                  )}
                  <div
                    ref={(el) => {
                      itemRefs.current[entry.id] = el;
                    }}
                    onMouseEnter={() => setActiveIndex(idx)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 8,
                      cursor: "pointer",
                      background: selected
                        ? "var(--fn-bg-hover, rgba(127,127,127,0.12))"
                        : "transparent",
                    }}
                    onClick={() => activate(entry, false)}
                  >
                    {entry.kind === "session" ? (
                      <>
                        <MessageSquare
                          size={14}
                          style={{ flexShrink: 0, opacity: 0.7 }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <Typography.Text
                            strong={selected}
                            ellipsis
                            style={{ display: "block", fontSize: 13 }}
                          >
                            {entry.session.title}
                          </Typography.Text>
                          <Typography.Text
                            type="secondary"
                            ellipsis
                            style={{ display: "block", fontSize: 11.5 }}
                          >
                            {entry.session.workspace_name}
                            {entry.session.branch
                              ? ` · ${entry.session.branch}`
                              : ""}
                          </Typography.Text>
                        </div>
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 11, flexShrink: 0 }}
                        >
                          {formatRelativeAge(entry.session.updated_at)}
                        </Typography.Text>
                        {canSplit && (
                          <Button
                            size="small"
                            type="text"
                            icon={<Columns2 size={13} />}
                            aria-label={t(
                              "workspaceSessions.openInSplit",
                              "在右侧分屏中打开",
                            )}
                            onClick={(e) => {
                              e.stopPropagation();
                              activate(entry, true);
                            }}
                          />
                        )}
                      </>
                    ) : (
                      <>
                        {entry.workspace.is_worktree ? (
                          <GitBranch
                            size={14}
                            style={{ flexShrink: 0, opacity: 0.7 }}
                          />
                        ) : (
                          <Folder
                            size={14}
                            style={{ flexShrink: 0, opacity: 0.7 }}
                          />
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <Typography.Text
                            strong={selected}
                            ellipsis
                            style={{ display: "block", fontSize: 13 }}
                          >
                            {entry.workspace.workspace_name}
                            {entry.workspace.branch
                              ? ` · ${entry.workspace.branch}`
                              : ""}
                          </Typography.Text>
                          <Typography.Text
                            type="secondary"
                            ellipsis
                            style={{ display: "block", fontSize: 11.5 }}
                          >
                            {entry.workspace.workspace_path}
                          </Typography.Text>
                        </div>
                        <Space size={2}>
                          <Button
                            size="small"
                            type="text"
                            icon={<Plus size={13} />}
                            onClick={(e) => {
                              e.stopPropagation();
                              activate(entry, false);
                            }}
                          >
                            {t("workspaceSessions.newSession", "新建会话")}
                          </Button>
                        </Space>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}
