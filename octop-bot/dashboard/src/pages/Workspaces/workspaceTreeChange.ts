import { useState } from "react";

export interface TreeChange {
  removed?: string;
  revealDir?: string;
}

export function affected(path: string, removed?: string) {
  return !!removed && (path === removed || path.startsWith(removed + "/"));
}

export function directoriesAfterChange(
  expanded: Set<string>,
  change: TreeChange,
) {
  const next = new Set(
    [...expanded].filter((dir) => !affected(dir, change.removed)),
  );
  if (change.revealDir && change.revealDir !== ".") {
    for (const dir of parentDirs(change.revealDir + "/")) next.add(dir);
  }
  return next;
}

export function parentDirs(path: string) {
  const next = new Set<string>();
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join("/"));
  return next;
}

export function useWorkspaceDraftPaths(workspaceId: string) {
  const [drafts, setDrafts] = useState(new Map<string, Set<string>>());
  function onDirtyChange(path: string, dirty: boolean) {
    setDrafts((previous) => {
      const paths = new Set(previous.get(workspaceId));
      if (dirty) paths.add(path);
      else paths.delete(path);
      return new Map(previous).set(workspaceId, paths);
    });
  }
  return { dirtyPaths: drafts.get(workspaceId), onDirtyChange };
}
