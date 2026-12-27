import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { message } from "antd";
import {
  workspacesApi,
  type StandaloneWorkspaceFileEntry as Entry,
  type StandaloneWorkspaceGitDiff as Diff,
  type StandaloneWorkspaceGitFile as Change,
} from "../../api/modules/workspaces";
import { apiErrorMessage } from "../../utils/apiError";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { getDocKind } from "../Agent/Workspace/utils/docKind";
import { getMediaKind } from "../Agent/Workspace/utils/mediaKind";
import {
  fileBasename,
  hasKnownBinaryExt,
} from "../OctopBot/aiTeam/taskFileProbe";
import { probeWorkspaceTextBlob } from "./workspaceCache";

interface Source {
  workspaceId: string;
  entry: Entry | null;
  change?: Change;
}

export interface WorkspaceSelection {
  source: Source;
  kind: "file" | "diff";
}

interface Preview {
  source: Source;
  text: string;
  isBinary: boolean;
  error?: string;
}

async function readPreview(source: Source, path: string): Promise<Preview> {
  const blob = await workspacesApi.fetchFileBlob(
    source.workspaceId,
    path,
    true,
  );
  return { source, ...(await probeWorkspaceTextBlob(blob, true)) };
}

export function useWorkspaceReader(workspaceId?: string) {
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState<WorkspaceSelection | null>(null);
  // Cache only the selection. Returning to a workspace must revalidate the
  // file, including any save completed while another workspace was visible.
  const selected = selection?.source;
  const source = useMemo(
    () =>
      selected && selected.workspaceId === workspaceId ? { ...selected } : null,
    [selected, workspaceId],
  );
  const entry = source?.entry ?? null;
  const change = source?.change;
  const viewKind = source && selection ? selection.kind : "file";
  const [diff, setDiff] = useState<{
    source: Source;
    result?: Diff;
    error?: string;
  } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const currentDiff = diff?.source === source ? diff : null;
  const currentFile = preview?.source === source ? preview : null;
  const binary = !!entry && hasKnownBinaryExt(entry.path);
  const needsText =
    viewKind === "file" &&
    entry &&
    !binary &&
    !getMediaKind(entry.path) &&
    !getDocKind(entry.path) &&
    !currentFile;

  useEffect(() => {
    if (!source || !entry || !needsText) return;
    let cancelled = false;
    void readPreview(source, entry.path).then(
      (file) => {
        if (!cancelled) setPreview(file);
      },
      (error) => {
        if (!cancelled)
          setPreview({
            source,
            text: "",
            isBinary: false,
            error: apiErrorMessage(error, "读取文件内容失败"),
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, entry, needsText]);

  useEffect(() => {
    if (!source || !change) return;
    let cancelled = false;
    void workspacesApi
      .gitDiff(source.workspaceId, change.path, change.staged)
      .then((result) => {
        if (cancelled) return;
        if (result.path !== change.path || result.staged !== change.staged) {
          setDiff({ source, error: "Git 差异与所选文件不匹配" });
          return;
        }
        setDiff({ source, result });
      })
      .catch((error) => {
        if (!cancelled)
          setDiff({
            source,
            error: apiErrorMessage(error, "读取 Git 差异失败"),
          });
      });
    return () => {
      cancelled = true;
    };
  }, [source, change]);

  function openFile(entry: Entry) {
    if (!workspaceId || entry.is_dir) return;
    setSelection({ source: { workspaceId, entry }, kind: "file" });
  }

  function openDiff(change: Change) {
    if (!workspaceId) return;
    const entry =
      change.status === "deleted"
        ? null
        : {
            path: change.path,
            name: fileBasename(change.path),
            size: 0,
            modified_ms: 0,
            is_dir: false,
          };
    setSelection({ source: { workspaceId, entry, change }, kind: "diff" });
  }

  function refresh() {
    setRevision((value) => value + 1);
    if (source) setSelection({ source: { ...source }, kind: viewKind });
  }

  const pendingDownloads = useRef(new Set<string>());
  useLayoutEffect(() => {
    const downloads = pendingDownloads.current;
    return () => {
      downloads.clear();
      pendingDownloads.current = new Set();
    };
  }, [workspaceId, source, revision]);
  async function download(path: string) {
    const downloads = pendingDownloads.current;
    if (!workspaceId || downloads.has(path)) return;
    downloads.add(path);
    try {
      const blob = await workspacesApi.fetchFileBlob(workspaceId, path, false);
      if (downloads.has(path)) await saveBlobAsFile(blob, fileBasename(path));
    } catch (err) {
      if (downloads.has(path))
        message.error(apiErrorMessage(err, "下载文件失败"));
    } finally {
      downloads.delete(path);
    }
  }

  return {
    selection,
    setSelection,
    openFile,
    openDiff,
    refresh,
    download,
    gitKey: change ? (change.staged ? "s:" : "w:") + change.path : null,
    stage: {
      activeEntry: entry,
      revision,
      viewKind,
      diffPath: change?.path,
      gitDiff: currentDiff?.result ?? null,
      gitDiffError: currentDiff?.error,
      gitDiffLoading: Boolean(change && !currentDiff),
      onRetryDiff: refresh,
      onViewKindChange: (kind: WorkspaceSelection["kind"]) => {
        if (entry && selection) setSelection({ ...selection, kind });
      },
      fileText: currentFile?.text ?? "",
      isBinary: binary || Boolean(currentFile?.isBinary),
      fileError: currentFile?.error ?? "",
      fileLoading: Boolean(needsText),
      onFileSaved: (text: string) => {
        if (source) setPreview({ source, text, isBinary: false });
      },
    },
  };
}
