import type { ComponentProps } from "react";
import { createPortal } from "react-dom";
import { useChatNavigate } from "../ChatRouteContext";
import { useChatHistoryRail } from "../hooks/useChatHistoryRail";
import ChatSidebarPanel from "./ChatSidebarPanel";
import { DirectoryActivityProvider } from "./DirectoryActivityProvider";

type Props = Omit<ComponentProps<typeof ChatSidebarPanel>, "onDeleteGroup"> &
  Omit<
    ComponentProps<typeof DirectoryActivityProvider>,
    "children" | "activeAgentId"
  > & {
    removeGroup: (id: string) => Promise<void>;
  };

export function ChatDirectoryRail({
  removeGroup,
  ownerId,
  messages,
  assignment,
  linkedTasks,
  ...panel
}: Props) {
  const rail = useChatHistoryRail();
  const navigate = useChatNavigate();
  if (!rail) return null;
  return createPortal(
    <DirectoryActivityProvider
      ownerId={ownerId}
      messages={messages}
      assignment={assignment}
      activeAgentId={panel.activeGroupId ? null : panel.resolvedAgentId}
      linkedTasks={linkedTasks}
      chiefId={panel.personalAssistantId}
    >
      <ChatSidebarPanel
        {...panel}
        onDeleteGroup={async (group) => {
          await removeGroup(group.group_id);
          try {
            const groupPath =
              "/chat/groups/" + encodeURIComponent(group.group_id);
            if (
              window.sessionStorage.getItem("octop.lastChatPath") === groupPath
            ) {
              window.sessionStorage.removeItem("octop.lastChatPath");
            }
          } catch {
            // Ignore storage access errors.
          }
          if (panel.activeGroupId === group.group_id)
            navigate("/chat", { replace: true });
        }}
      />
    </DirectoryActivityProvider>,
    rail,
  );
}
