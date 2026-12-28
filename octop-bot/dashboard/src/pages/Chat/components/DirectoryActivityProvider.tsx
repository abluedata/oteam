import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import type { ChatMessage } from "../hooks/useChat";
import { isExpertSource, taskConversations } from "../utils/taskConversations";

type Preview = { text: string; at: number; handoff?: "expert" | "chief" };
type Props = {
  children: ReactNode;
  ownerId?: number | null;
  chiefId?: string;
  activeAgentId?: string | null;
  assignment?: boolean;
  messages?: readonly ChatMessage[] | null;
  linkedTasks?: LinkedTaskMessage[] | null;
};

const Activity = createContext<{
  previews: ReadonlyMap<string, Preview>;
  timezone: string;
}>({ previews: new Map(), timezone: "UTC" });

function latestMessage(messages?: readonly ChatMessage[] | null) {
  if (!messages) return;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (
      (msg.role !== "user" && msg.role !== "assistant") ||
      msg.toolData ||
      msg.hitlData ||
      msg.status === "error" ||
      msg.steerPending
    )
      continue;
    const text =
      (msg.contentBlocks?.length
        ? msg.contentBlocks
            .filter((block) => block.type === "text")
            .map((block) => block.content)
            .join("")
        : msg.content
      ).trim() || msg.attachments?.[0]?.filename;
    if (text) return { text: text.slice(0, 160), at: msg.timestamp };
  }
}

function handoffs(items: LinkedTaskMessage[], chiefId?: string) {
  const ids = new Set<string>();
  for (const item of items) {
    item.execution_steps?.forEach((step) => ids.add(step.agent));
    item.selected_expert_ids?.forEach((id) => ids.add(id));
  }
  const result = new Map<string, Preview>();
  for (const id of ids) {
    // Share the task panel's recipient, revocation and linked-round rules.
    for (const { latest } of taskConversations(items, id)) {
      const at = latest.created_at * 1000;
      const text = latest.title.trim() || latest.request_text?.trim();
      if (text && at >= (result.get(id)?.at ?? 0))
        result.set(id, {
          text: text.slice(0, 160),
          at,
          handoff: isExpertSource(latest, chiefId) ? "expert" : "chief",
        });
    }
  }
  return result;
}

// Keep only the visible snippets for this mounted account. Do not fetch historical
// threads, persist transcripts, or use an assignment thread as a direct message.
export function DirectoryActivityProvider(props: Props) {
  return <AccountActivity key={props.ownerId ?? "guest"} {...props} />;
}

function AccountActivity({
  activeAgentId,
  chiefId,
  assignment,
  messages,
  linkedTasks,
  children,
}: Props) {
  const timezone = useServerTimezone();
  const [seen, setSeen] = useState(() => new Map<string, Preview>());
  const [tasks, setTasks] = useState(() => new Map<string, Preview>());
  const directId = assignment || !messages ? null : activeAgentId;
  const direct = directId ? latestMessage(messages) : undefined;
  const text = direct?.text;
  const at = direct?.at;
  useEffect(() => {
    if (!directId) return;
    setSeen((old) => {
      const next = new Map(old);
      if (text && at) next.set(directId, { text, at });
      else next.delete(directId);
      return next;
    });
  }, [directId, text, at]);
  useEffect(() => {
    if (linkedTasks) setTasks(handoffs(linkedTasks, chiefId));
  }, [linkedTasks, chiefId]);
  const previews = useMemo(() => {
    const next = new Map(seen);
    for (const [id, task] of tasks)
      if (task.at >= (next.get(id)?.at ?? 0)) next.set(id, task);
    return next;
  }, [seen, tasks]);
  return (
    <Activity.Provider value={{ previews, timezone }}>
      {children}
    </Activity.Provider>
  );
}

export function useDirectoryPreview(agentId: string) {
  const { previews, timezone } = useContext(Activity);
  return { preview: previews.get(agentId), timezone };
}
