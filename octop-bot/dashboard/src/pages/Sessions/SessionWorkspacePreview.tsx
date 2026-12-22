import {
  localFileActions,
  localFilePath,
} from "../../components/LocalFileMenu";
import { TabContextMenu } from "./TabContextMenu";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import WorkspaceFileIcon from "../Workspaces/WorkspaceFileIcon";
import { GitBranch, X } from "lucide-react";
import type {
  StandaloneWorkspaceFileEntry,
  StandaloneWorkspaceGitFile,
} from "../../api/modules/workspaces";
import { fileBasename } from "../OctopBot/aiTeam/taskFileProbe";
import styles from "./SessionWorkspaceDrawer.module.less";

export type PreviewTab =
  | { key: string; kind: "file"; entry: StandaloneWorkspaceFileEntry }
  | { key: string; kind: "diff"; entry: StandaloneWorkspaceGitFile };

export function PreviewTabs({
  tabs,
  active,
  dirtyPaths,
  root,
  onSelect,
  onClose,
}: {
  tabs: PreviewTab[];
  active: PreviewTab;
  dirtyPaths?: Set<string>;
  root?: string;
  onSelect: (item: PreviewTab) => void;
  onClose: (items: PreviewTab[]) => void;
}) {
  const { t } = useTranslation();
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const tab = current.current?.parentElement;
    if (!tab?.parentElement) return;
    const reveal = () =>
      tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(tab.parentElement);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [active.key]);
  return (
    <div className={styles.tabs} role="tablist" aria-label="工作区预览">
      {tabs.map((item) => {
        const selected = item.key === active.key;
        const name = fileBasename(item.entry.path);
        const label =
          item.kind === "file"
            ? name
            : name + (item.entry.staged ? " · 已暂存" : " · Git");
        return (
          <TabContextMenu
            key={item.key}
            tabs={tabs}
            target={item}
            onClose={onClose}
            actions={localFileActions(
              t,
              localFilePath(item.entry.path, root),
              true,
            )}
            copies={[
              ["复制文件名", name],
              ["复制文件路径", item.entry.path],
            ]}
          >
            <div className={styles.tab} data-active={selected}>
              <button
                type="button"
                role="tab"
                ref={selected ? current : undefined}
                aria-selected={selected}
                title={item.entry.path}
                onClick={() => onSelect(item)}
              >
                {item.kind === "file" ? (
                  <WorkspaceFileIcon path={item.entry.path} size={13} />
                ) : (
                  <GitBranch size={13} />
                )}
                <span>{label}</span>
                {item.kind === "file" && dirtyPaths?.has(item.entry.path) && (
                  <i
                    className={styles.dirtyDot}
                    data-unsaved=""
                    title={t("workspace.unsavedChanges")}
                  />
                )}
              </button>
              <button
                type="button"
                aria-label={`关闭 ${label}`}
                onClick={() => onClose([item])}
              >
                <X size={12} />
              </button>
            </div>
          </TabContextMenu>
        );
      })}
    </div>
  );
}
