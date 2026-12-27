import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  type StandaloneWorkspaceFileEntry,
  workspacesApi,
} from "../../api/modules/workspaces";

export function useWorkspaceSearch(workspaceId: string | null | undefined) {
  const [searchQuery, setQuery] = useState("");
  const [searchResults, setResults] = useState<StandaloneWorkspaceFileEntry[]>(
    [],
  );
  const [searchLoading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), [workspaceId]);

  // Start the request in the input event so it overlaps React rendering.
  const setSearchQuery = useCallback(
    (query: string) => {
      pending.current?.abort();
      setQuery(query);
      const q = query.trim();
      if (!workspaceId || !q) {
        setLoading(false);
        setResults([]);
        return;
      }
      const controller = new AbortController();
      pending.current = controller;
      const { signal } = controller;
      setLoading(true);
      const finish = (entries: StandaloneWorkspaceFileEntry[]) => {
        if (signal.aborted) return;
        setResults(entries);
        setLoading(false);
      };
      void workspacesApi.listFiles(workspaceId, ".", q, signal).then(
        (res) => finish(res.entries),
        () => finish([]),
      );
    },
    [workspaceId],
  );

  return { searchQuery, setSearchQuery, searchResults, searchLoading };
}
