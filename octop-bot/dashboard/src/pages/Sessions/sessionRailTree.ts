import type {
  LocalSessionSummary,
  LocalSessionWorkspaceGroup,
} from "../../api/modules/localSessions";
import type { WorkspaceTreeNode } from "./SessionRailWorkspaceGroup";

export function matchesSession(
  item: LocalSessionSummary,
  query: string,
): boolean {
  if (!query) return true;
  return (
    item.title.toLowerCase().includes(query) ||
    item.workspace_name.toLowerCase().includes(query) ||
    item.workspace_path.toLowerCase().includes(query) ||
    (item.branch ?? "").toLowerCase().includes(query) ||
    item.provider_label.toLowerCase().includes(query) ||
    item.preview.toLowerCase().includes(query) ||
    item.model.toLowerCase().includes(query)
  );
}

export function buildSessionWorkspaceTree(
  rawGroups: LocalSessionWorkspaceGroup[],
  q: string,
  statusFilter: "all" | "running",
): WorkspaceTreeNode[] {
  const filteredById = new Map<string, LocalSessionWorkspaceGroup>();

  for (const group of rawGroups) {
    const wsHit =
      !q ||
      group.workspace_name.toLowerCase().includes(q) ||
      group.workspace_path.toLowerCase().includes(q) ||
      (group.branch ?? "").toLowerCase().includes(q);
    const sessions = group.sessions.filter((item) => {
      if (statusFilter === "running" && !item.is_turn_active) {
        return false;
      }
      return wsHit || matchesSession(item, q);
    });
    filteredById.set(group.workspace_id, { ...group, sessions });
  }

  const childrenByParent = new Map<string, LocalSessionWorkspaceGroup[]>();
  const roots: LocalSessionWorkspaceGroup[] = [];

  for (const group of filteredById.values()) {
    if (
      group.is_worktree &&
      group.parent_workspace_id &&
      filteredById.has(group.parent_workspace_id)
    ) {
      const list = childrenByParent.get(group.parent_workspace_id) ?? [];
      list.push(group);
      childrenByParent.set(group.parent_workspace_id, list);
    } else {
      roots.push(group);
    }
  }

  const nodes: WorkspaceTreeNode[] = [];
  for (const root of roots) {
    const children = childrenByParent.get(root.workspace_id) ?? [];
    const activeWorktrees = children.filter((wt) => wt.sessions.length > 0);
    const emptyWorktrees =
      !q && statusFilter === "all"
        ? children.filter((wt) => wt.sessions.length === 0)
        : [];

    if (statusFilter === "running") {
      if (root.sessions.length === 0 && activeWorktrees.length === 0) {
        continue;
      }
    } else if (q) {
      const rootNameMatch =
        root.workspace_name.toLowerCase().includes(q) ||
        root.workspace_path.toLowerCase().includes(q) ||
        (root.branch ?? "").toLowerCase().includes(q);
      const childNameMatch = children.some(
        (wt) =>
          wt.workspace_name.toLowerCase().includes(q) ||
          (wt.branch ?? "").toLowerCase().includes(q),
      );
      if (
        root.sessions.length === 0 &&
        activeWorktrees.length === 0 &&
        !rootNameMatch &&
        !childNameMatch
      ) {
        continue;
      }
    }

    nodes.push({ group: root, activeWorktrees, emptyWorktrees });
  }

  return nodes;
}

export function computeDuplicateWorkspaceNames(
  tree: WorkspaceTreeNode[],
): Set<string> {
  const counts = new Map<string, number>();
  for (const node of tree) {
    const key = node.group.workspace_name.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set(
    Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([key]) => key),
  );
}
