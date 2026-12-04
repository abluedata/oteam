import { fireEvent, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { describe, expect, it, vi } from "vitest";
import ChatFreeGroupList from "./ChatFreeGroupList";
import type { BotGroup, WorkspaceBot } from "../../../api/modules/octopBot";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: unknown) =>
      typeof fallback === "string"
        ? fallback
        : typeof fallback === "object" &&
          fallback !== null &&
          "defaultValue" in fallback
        ? String((fallback as { defaultValue: string }).defaultValue)
        : _key,
  }),
}));

const BOTS: WorkspaceBot[] = [
  { agent_id: "chief", name: "总管助手", is_main: true, is_private: false },
  { agent_id: "writer", name: "文案助手", is_main: false, is_private: false },
];

const GROUPS: BotGroup[] = [
  {
    group_id: "grp-1",
    name: "选题头脑风暴",
    admin_id: "chief",
    member_ids: ["chief", "writer"],
    reply_mode: "admin_first",
  },
  {
    group_id: "grp-2",
    name: "代码评审群",
    admin_id: "chief",
    member_ids: ["chief"],
    reply_mode: "all_members",
  },
];

describe("ChatFreeGroupList", () => {
  it("renders groups, filters by query, and dispatches select/create callbacks", () => {
    const onSelect = vi.fn();
    const onCreate = vi.fn();

    const { rerender } = render(
      <ConfigProvider>
        <ChatFreeGroupList
          groups={GROUPS}
          bots={BOTS}
          activeGroupId="grp-1"
          searchQuery=""
          onSelectGroup={onSelect}
          onCreateGroup={onCreate}
          onEditGroup={vi.fn()}
          onDeleteGroup={vi.fn(async () => undefined)}
        />
      </ConfigProvider>,
    );

    expect(screen.getByText("选题头脑风暴")).toBeInTheDocument();
    expect(screen.getByText("代码评审群")).toBeInTheDocument();
    fireEvent.click(screen.getByText("代码评审群"));
    expect(onSelect).toHaveBeenCalledWith("grp-2");

    fireEvent.click(screen.getByRole("button", { name: "新建 AI 群聊" }));
    expect(onCreate).toHaveBeenCalledTimes(1);

    // Search filters by member name as well as group name
    rerender(
      <ConfigProvider>
        <ChatFreeGroupList
          groups={GROUPS}
          bots={BOTS}
          activeGroupId="grp-1"
          searchQuery="文案助手"
          onSelectGroup={onSelect}
          onCreateGroup={onCreate}
          onEditGroup={vi.fn()}
          onDeleteGroup={vi.fn(async () => undefined)}
        />
      </ConfigProvider>,
    );

    expect(screen.getByText("选题头脑风暴")).toBeInTheDocument();
    expect(screen.queryByText("代码评审群")).not.toBeInTheDocument();
  });
});
