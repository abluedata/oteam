import { useLayoutEffect, useRef, useState } from "react";
import {
  Input,
  Modal,
  message,
  type DropdownProps,
  type MenuProps,
} from "antd";
import {
  Copy,
  CopyPlus,
  Download,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  ClipboardPaste,
  Paperclip,
  Pencil,
  RefreshCw,
  Scissors,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  workspacesApi,
  type StandaloneWorkspaceFileEntry as Entry,
} from "../../api/modules/workspaces";
import {
  localFileActions,
  localFilePath,
} from "../../components/LocalFileMenu";
import { copyText } from "../../utils/copyText";
import { affected, type TreeChange } from "./workspaceTreeChange";

interface Options {
  workspaceId?: string;
  root?: string;
  writable?: boolean;
  dirtyPaths?: Set<string>;
  expanded: Set<string>;
  onOpen: (entry: Entry) => void;
  onToggle: (path: string) => void;
  onChange: (change: TreeChange) => void;
  onDownload: (path: string) => void;
  onAttach?: (path: string) => void;
  onRefresh: () => void;
}
type Prompt = "createFile" | "createFolder" | "rename" | "duplicate" | "trash";
type Clipboard = { entry: Entry; action: "copy" | "move" };

function parent(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/"))) || ".";
}
function join(dir: string, name: string) {
  return dir === "." ? name : dir + "/" + name;
}

export function useWorkspaceMenu(options: Options) {
  const { t } = useTranslation();
  const {
    workspaceId,
    root,
    writable,
    expanded,
    onOpen,
    onToggle,
    onChange,
    onDownload,
    onAttach,
    onRefresh,
  } = options;
  const [open, setOpen] = useState(false);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const path = entry?.path ?? ".";
  const dir = entry?.is_dir ? path : parent(path);
  const editable =
    writable &&
    (!entry || !path.split("/").some((part) => part.startsWith(".")));
  const destination = clipboard && join(dir, clipboard.entry.name);
  const titles = {
    createFile: t("workspace.createFile", "新建文件"),
    createFolder: t("workspace.createFolder", "新建文件夹"),
    rename: t("workspace.rename", "重命名"),
    duplicate: t("workspaceMenu.duplicate", "创建副本"),
    trash: t("workspaceMenu.trash", "移到废纸篓"),
  };

  function ask(kind: Prompt) {
    let initial = "";
    if (entry && kind === "rename") initial = entry.name;
    if (entry && kind === "duplicate") {
      const dot = entry.is_dir ? -1 : entry.name.lastIndexOf(".");
      const index = dot > 0 ? dot : entry.name.length;
      initial =
        entry.name.slice(0, index) +
        " " +
        t("workspaceMenu.suffix", "副本") +
        entry.name.slice(index);
    }
    setName(initial);
    setPrompt(kind);
  }

  async function run(operation: () => Promise<unknown>, change: TreeChange) {
    if (busy || !workspaceId || !writable) return;
    if (
      change.removed &&
      options.dirtyPaths &&
      [...options.dirtyPaths].some((file) => affected(file, change.removed))
    ) {
      message.warning(t("workspaceMenu.unsaved"));
      return;
    }
    setBusy(true);
    try {
      await operation();
      if (!mounted.current) return;
      setPrompt(null);
      if (clipboard && affected(clipboard.entry.path, change.removed))
        setClipboard(null);
      onChange(change);
      message.success(t("workspaceMenu.done", "操作成功"));
    } catch (error) {
      message.error(
        t(
          (error as { status?: number }).status === 409
            ? "workspaceMenu.conflict"
            : "workspaceMenu.failed",
        ),
      );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function confirm() {
    if (!workspaceId || !prompt) return;
    if (prompt === "trash") {
      void run(() => workspacesApi.fileAction(workspaceId, "trash", path), {
        removed: path,
      });
      return;
    }
    const clean = name.trim();
    if (
      !clean ||
      clean.startsWith(".") ||
      clean.endsWith(".") ||
      /[\\/:]/.test(clean)
    ) {
      message.warning(
        t(
          "workspaceMenu.invalid",
          "请输入有效名称，不能以点开头或包含路径分隔符。",
        ),
      );
      return;
    }
    const folder =
      prompt === "rename" || prompt === "duplicate" ? parent(path) : dir;
    const created = join(folder, clean);
    if (prompt === "createFolder") {
      void run(() => workspacesApi.createFolder(workspaceId, folder, clean), {
        revealDir: folder,
      });
    } else if (prompt === "createFile") {
      void run(() => workspacesApi.fileAction(workspaceId, "create", created), {
        revealDir: folder,
      });
    } else {
      const moving = prompt === "rename";
      void run(
        () =>
          workspacesApi.fileAction(
            workspaceId,
            moving ? "move" : "copy",
            path,
            created,
          ),
        { revealDir: folder, removed: moving ? path : undefined },
      );
    }
  }

  async function copy(value: string) {
    if (await copyText(value))
      message.success(t("common.copied", "已复制到剪贴板"));
    else message.error(t("common.copyFailed", "复制到剪贴板失败"));
  }

  const items: NonNullable<MenuProps["items"]> = [];
  function item(
    key: string,
    label: string,
    Icon: typeof Copy,
    onClick: () => void,
    disabled = false,
  ) {
    items.push({
      key,
      label,
      icon: <Icon size={15} />,
      onClick,
      disabled,
      danger: key === "trash",
    });
  }
  function divider() {
    if (items.length) items.push({ type: "divider" });
  }
  if (entry && onAttach) {
    item("attach", t("workspaceMenu.attach", "添加到当前对话"), Paperclip, () =>
      onAttach(path),
    );
    divider();
  }
  if (editable) {
    item("createFile", titles.createFile, FilePlus, () => ask("createFile"));
    item("createFolder", titles.createFolder, FolderPlus, () =>
      ask("createFolder"),
    );
    divider();
  }
  if (!entry)
    item("refresh", t("common.refresh", "刷新"), RefreshCw, onRefresh);
  else if (entry.is_dir)
    item(
      "toggle",
      expanded.has(path)
        ? t("workspaceMenu.collapse", "折叠文件夹")
        : t("workspaceMenu.expand", "展开文件夹"),
      Folder,
      () => onToggle(path),
    );
  else {
    item("open", t("workspaceMenu.open", "在 Oteam 打开"), FileText, () =>
      onOpen(entry),
    );
    item("download", t("common.download", "下载"), Download, () =>
      onDownload(path),
    );
  }
  const full = localFilePath(path, root);
  items.push(...localFileActions(t, full));
  if (editable && (entry || clipboard)) {
    divider();
    if (entry) {
      item("cut", t("workspaceMenu.cut", "剪切"), Scissors, () =>
        setClipboard({ entry, action: "move" }),
      );
      item(
        "copy",
        t(entry.is_dir ? "workspaceMenu.copyFolder" : "workspaceMenu.copyFile"),
        Copy,
        () => setClipboard({ entry, action: "copy" }),
      );
    }
    if (clipboard && destination && workspaceId) {
      const { entry: source, action } = clipboard;
      item(
        "paste",
        t("workspaceMenu.paste", "粘贴"),
        ClipboardPaste,
        () => {
          void run(
            () =>
              workspacesApi.fileAction(
                workspaceId,
                action,
                source.path,
                destination,
              ),
            {
              revealDir: dir,
              removed: action === "move" ? source.path : undefined,
            },
          );
        },
        affected(destination, source.path),
      );
    }
  }
  divider();
  if (full) {
    item(
      "absolute",
      t("workspaceMenu.absolute", "复制路径"),
      Copy,
      () => void copy(full),
    );
  }
  item(
    "relative",
    t("workspaceMenu.relative", "复制相对路径"),
    Copy,
    () => void copy(path),
  );
  if (editable && entry) {
    divider();
    item("rename", titles.rename, Pencil, () => ask("rename"));
    item("duplicate", titles.duplicate, CopyPlus, () => ask("duplicate"));
    item("trash", titles.trash, Trash2, () => ask("trash"));
  }

  const dropdown: DropdownProps = {
    trigger: ["contextMenu"],
    align: {
      offset: [0, 0],
      overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true },
    },
    open,
    onOpenChange: setOpen,
    disabled: !workspaceId || busy,
    destroyOnHidden: true,
    autoFocus: true,
    menu: {
      items,
      style: {
        minWidth: 220,
        maxHeight: "calc(100vh - 24px)",
        overflowY: "auto",
        fontSize: 13,
      },
    },
  };
  return {
    dropdown,
    target: open ? entry?.path : undefined,
    setEntry,
    newFolder: () => {
      setEntry(null);
      ask("createFolder");
    },
    dialog: prompt && (
      <Modal
        open
        title={titles[prompt]}
        onCancel={() => !busy && setPrompt(null)}
        onOk={confirm}
        confirmLoading={busy}
        okButtonProps={{ danger: prompt === "trash" }}
        okText={titles[prompt]}
        cancelText={t("common.cancel", "取消")}
        width={400}
      >
        {prompt === "trash" ? (
          <p style={{ overflowWrap: "anywhere" }}>
            {t("workspaceMenu.confirmTrash", {
              defaultValue:
                "将「{{path}}」移到工作区所在电脑的废纸篓？文件夹中的内容也会一起移走。",
              path,
            })}
          </p>
        ) : (
          <>
            <p style={{ overflowWrap: "anywhere" }}>
              {prompt === "rename" || prompt === "duplicate" ? path : dir}
            </p>
            <Input
              autoFocus
              value={name}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setName(event.target.value)}
              placeholder={t(
                prompt === "createFolder"
                  ? "workspace.newFolderName"
                  : "workspace.newFileName",
              )}
              onPressEnter={(event) => {
                if (!event.nativeEvent.isComposing) confirm();
              }}
            />
          </>
        )}
      </Modal>
    ),
  };
}
