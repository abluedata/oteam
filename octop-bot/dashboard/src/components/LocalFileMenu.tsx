import type { ReactElement } from "react";
import { Dropdown, message, type MenuProps } from "antd";
import { Copy, Files, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { getDesktopBridge } from "../utils/desktopBridge";
import { copyText } from "../utils/copyText";

type Items = NonNullable<MenuProps["items"]>;

/** Resolve the file, not the link caption or the active workspace in another pane. */
export function localFilePath(path: string, root?: string) {
  const absolute = (name: string) => /^(?:\/|[a-z]:\/)/i.test(name);
  const file = path.replace(/\\/g, "/");
  const base = root?.replace(/\\/g, "/");
  if (!file || (!absolute(file) && (!base || !absolute(base)))) return null;
  const full = absolute(file)
    ? file
    : file === "."
    ? base!
    : base!.replace(/\/+$/, "") + "/" + file;
  if (
    full.startsWith("//") ||
    full.split("/").includes("..") ||
    full.includes("\0")
  )
    return null;
  const cleaned = full.replace(/\/\.(?=\/|$)/g, "").replace(/\/{2,}/g, "/");
  return cleaned || "/";
}

export function localFileActions(
  t: TFunction,
  path: string | null,
  includeCopy = false,
  folder = false,
): Items {
  const files = getDesktopBridge()?.localFiles;
  if (
    !files ||
    !path ||
    (files.platform === "win32") !== /^[a-z]:\//i.test(path)
  )
    return [];
  const label =
    files.platform === "darwin"
      ? t("workspaceMenu.finder", "在访达中显示")
      : files.platform === "win32"
      ? t("workspaceMenu.explorer", "在文件资源管理器中显示")
      : t("workspaceMenu.manager", "在文件管理器中显示");
  const invoke = async (action: "copy" | "reveal") => {
    try {
      if (await files[action](path)) {
        if (action === "copy")
          message.success(t("common.copied", "已复制到剪贴板"));
        return;
      }
    } catch {
      // A restarted desktop shell can close the IPC channel mid-request.
    }
    message.error(
      action === "copy"
        ? t("common.copyFailed", "复制到剪贴板失败")
        : t(
            "workspaceMenu.revealFailed",
            "无法在文件管理器中显示，请检查路径和访问权限。",
          ),
    );
  };
  const items: Items = [
    {
      key: "reveal",
      label,
      icon: <FolderOpen size={15} />,
      onClick: () => void invoke("reveal"),
    },
  ];
  if (includeCopy)
    items.push({
      key: "copyLocalFile",
      label: folder
        ? t("workspaceMenu.copyFolder", "复制文件夹")
        : t("workspaceMenu.copyFile", "复制文件"),
      icon: <Files size={15} />,
      onClick: () => void invoke("copy"),
    });
  return items;
}

export function LocalFileMenu({
  path,
  root,
  folder = false,
  children,
}: {
  path: string;
  root?: string;
  folder?: boolean;
  children: ReactElement;
}) {
  const { t } = useTranslation();
  const full = localFilePath(path, root);
  const items = localFileActions(t, full, true, folder);
  if (!full || !items.length) return children;
  const display =
    getDesktopBridge()?.localFiles?.platform === "win32"
      ? full.replace(/\//g, "\\")
      : full;
  return (
    <Dropdown
      trigger={["contextMenu"]}
      destroyOnHidden
      align={{
        offset: [0, 0],
        overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true },
      }}
      menu={{
        onClick: ({ domEvent }) => domEvent.stopPropagation(),
        style: { minWidth: 220, maxWidth: "min(360px, 90vw)" },
        items: [
          {
            key: "path",
            disabled: true,
            label: (
              <div
                title={display}
                dir="auto"
                style={{
                  fontFamily: "var(--fn-font-mono)",
                  fontSize: 11,
                  color: "var(--fn-text-secondary)",
                  maxWidth: "min(314px, calc(90vw - 42px))",
                  overflow: "hidden",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                }}
              >
                {display}
              </div>
            ),
          },
          { type: "divider" },
          ...items,
          { type: "divider" },
          {
            key: "copyPath",
            icon: <Copy size={15} />,
            label: t("workspaceMenu.absolute", "复制路径"),
            onClick: async () => {
              if (await copyText(display))
                message.success(t("common.copied", "已复制到剪贴板"));
              else message.error(t("common.copyFailed", "复制到剪贴板失败"));
            },
          },
        ],
      }}
    >
      {children}
    </Dropdown>
  );
}
