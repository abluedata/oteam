import type { ReactElement } from "react";
import { Dropdown, message, type MenuProps } from "antd";
import { Copy, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { copyText } from "../../utils/copyText";

export function TabContextMenu<T>({
  tabs,
  target,
  onClose,
  actions = [],
  copies,
  children,
}: {
  tabs: T[];
  target: T;
  onClose: (items: T[]) => void;
  actions?: MenuProps["items"];
  copies: [string, string][];
  children: ReactElement;
}) {
  const { t } = useTranslation();
  const close = (key: string, label: string, items: T[]) => ({
    key,
    label,
    icon: <X size={15} />,
    disabled: !items.length,
    onClick: () => onClose(items),
  });
  return (
    <Dropdown
      trigger={["contextMenu"]}
      menu={{
        onClick: ({ domEvent }) => domEvent.stopPropagation(),
        items: [
          close("current", t("workspaceSessions.tabClose", "关闭标签页"), [
            target,
          ]),
          close(
            "others",
            t("workspaceSessions.tabOthers", "关闭其他标签页"),
            tabs.filter((item) => item !== target),
          ),
          close(
            "right",
            t("workspaceSessions.tabRight", "关闭右侧标签页"),
            tabs.slice(tabs.indexOf(target) + 1),
          ),
          close("all", t("workspaceSessions.tabAll", "关闭所有标签页"), tabs),
          { type: "divider" },
          ...actions,
          ...copies.map(([label, value]) => ({
            key: label,
            label,
            icon: <Copy size={15} />,
            disabled: !value,
            onClick: async () => {
              if (await copyText(value))
                message.success(t("common.copied", "已复制"));
              else message.error(t("common.copyFailed", "复制失败"));
            },
          })),
        ],
      }}
    >
      {children}
    </Dropdown>
  );
}
