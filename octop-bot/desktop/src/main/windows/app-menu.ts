import type { MenuItemConstructorOptions } from "electron";
import { PRODUCT_NAME } from "../../shared/product";

/**
 * Hidden Windows/Linux application menu. No menu bar is painted in the window
 * (native or page-drawn), but installing this template keeps standard
 * accelerators active (copy/paste, reload, DevTools, zoom, fullscreen, close).
 */

export interface WindowsAppMenuLabels {
  file: string;
  edit: string;
  view: string;
  help: string;
  about: string;
}

export function windowsAppMenuLabels(locale: string): WindowsAppMenuLabels {
  if (locale.toLowerCase().startsWith("zh")) {
    return {
      file: "文件",
      edit: "编辑",
      view: "视图",
      help: "帮助",
      about: `关于 ${PRODUCT_NAME}`,
    };
  }
  return {
    file: "File",
    edit: "Edit",
    view: "View",
    help: "Help",
    about: `About ${PRODUCT_NAME}`,
  };
}

export function windowsApplicationMenu(
  locale: string,
  onAbout: () => void,
): MenuItemConstructorOptions[] {
  const labels = windowsAppMenuLabels(locale);
  return [
    {
      label: labels.file,
      submenu: [
        { id: "close", role: "close" },
        { type: "separator" },
        { id: "quit", role: "quit" },
      ],
    },
    {
      label: labels.edit,
      submenu: [
        { id: "undo", role: "undo" },
        { id: "redo", role: "redo" },
        { type: "separator" },
        { id: "cut", role: "cut" },
        { id: "copy", role: "copy" },
        { id: "paste", role: "paste" },
        { id: "delete", role: "delete" },
        { type: "separator" },
        { id: "selectAll", role: "selectAll" },
      ],
    },
    {
      label: labels.view,
      submenu: [
        { id: "reload", role: "reload" },
        { id: "forceReload", role: "forceReload" },
        { id: "toggleDevTools", role: "toggleDevTools" },
        { type: "separator" },
        { id: "resetZoom", role: "resetZoom" },
        { id: "zoomIn", role: "zoomIn" },
        { id: "zoomOut", role: "zoomOut" },
        { type: "separator" },
        { id: "togglefullscreen", role: "togglefullscreen" },
      ],
    },
    {
      label: labels.help,
      submenu: [{ id: "about", label: labels.about, click: onAbout }],
    },
  ];
}
