import { useEffect, useRef } from "react";
import { FileText, GitBranch, X } from "lucide-react";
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
  onSelect,
  onClose,
}: {
  tabs: PreviewTab[];
  active: PreviewTab;
  onSelect: (item: PreviewTab) => void;
  onClose: (item: PreviewTab) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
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
          <div key={item.key} className={styles.tab} data-active={selected}>
            <button
              type="button"
              role="tab"
              ref={selected ? current : undefined}
              aria-selected={selected}
              title={item.entry.path}
              onClick={() => onSelect(item)}
            >
              {item.kind === "file" ? (
                <FileText size={13} />
              ) : (
                <GitBranch size={13} />
              )}
              <span>{label}</span>
            </button>
            <button
              type="button"
              aria-label={`关闭 ${label}`}
              onClick={() => onClose(item)}
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
