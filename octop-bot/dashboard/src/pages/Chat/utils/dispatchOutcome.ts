import type { TFunction } from "i18next";
import type { ChatMessage, ToolCallData } from "../hooks/sseHelpers";
import {
  chiefToolName,
  taskAccess,
  isTaskMutationTool,
  type DispatchProposal,
} from "./dispatchProposal";

type State =
  | "accepted"
  | "declined"
  | "partial"
  | "confirmation"
  | "unverified";
type Receipt = { state: State; ids: string[]; version?: number };

export function dispatchOutcome(tool?: ToolCallData): Receipt | undefined {
  if (
    !tool ||
    tool.output === undefined ||
    tool.errorCode ||
    tool.returnCode ||
    (tool.pluginId && tool.pluginId !== "builtin") ||
    (!isTaskMutationTool(tool.name) &&
      chiefToolName(tool.name) !== "octop_bot_propose_dispatch")
  )
    return;
  const unknown: Receipt = { state: "unverified", ids: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(tool.output);
  } catch {
    return unknown;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return unknown;
  const data = raw as Record<string, unknown>;
  if (
    data.type === "dispatch_proposal" &&
    typeof data.proposal_id === "string" &&
    data.proposal_id
  ) {
    return { state: "confirmation", ids: [] };
  }
  if (typeof data.accepted !== "boolean") return unknown;
  const ids = [
    data.task_id,
    ...(Array.isArray(data.task_ids) ? data.task_ids : []),
  ].filter((id): id is string => typeof id === "string" && !!id);
  const partial = typeof data.started === "number" && data.started > 0;
  return {
    state: data.accepted ? "accepted" : partial ? "partial" : "declined",
    ids,
    version:
      typeof data.requirements_version === "number"
        ? data.requirements_version
        : undefined,
  };
}

export function combinedOutcome(tools: ChatMessage[]) {
  const states = new Set(
    tools.flatMap((m) => {
      if (m.status === "error" || m.status === "streaming" || m.errorInfo)
        return [];
      const receipt = dispatchOutcome(m.toolData);
      return receipt ? [receipt.state] : [];
    }),
  );
  if (
    states.has("partial") ||
    (states.has("accepted") && states.has("declined"))
  )
    return "partial";
  if (states.has("confirmation")) return "confirmation";
  if (states.has("declined")) return "declined";
  if (states.has("unverified")) return "unverified";
  return states.has("accepted") ? "accepted" : undefined;
}
export function dispatchLabel(state: State, t: TFunction) {
  switch (state) {
    case "accepted":
      return t("dispatchProposal.acceptedByTool", "已受理");
    case "partial":
      return t("dispatchProposal.partial", "部分受理");
    case "confirmation":
      return t("dispatchProposal.pendingByTool", "待确认");
    case "declined":
      return t("dispatchProposal.declined", "未派出");
    case "unverified":
      return t("dispatchProposal.unverified", "受理状态未确认");
  }
}

export function confirmationLabel(proposal: DispatchProposal, t: TFunction) {
  return proposal.interrupt
    ? t("dispatchProposal.interrupt", "请求打断并追加")
    : proposal.action === "append"
    ? t("dispatchProposal.append", "确认追加")
    : proposal.action === "reply"
    ? t("dispatchProposal.reply", "确认回答")
    : proposal.action === "reopen"
    ? t("dispatchProposal.reopen", "确认续聊")
    : proposal.workspaces.some(taskAccess)
    ? t("dispatchProposal.confirmTaskAccess", "授权并派活")
    : t("dispatchProposal.confirmDispatch", "确认派活");
}

// Only adjust an explicit click instruction next to the corresponding card.
// Quoted requests, inactive historical tools and unrelated publishing guidance stay intact.
export function proposalGuidance(
  message: ChatMessage,
  proposals: DispatchProposal[],
  t: TFunction,
  accepted: (proposal: DispatchProposal) => boolean,
  stopped?: (proposal: DispatchProposal) => boolean,
) {
  if (proposals.length !== 1) return message;
  const p = proposals[0];
  const label = confirmationLabel(p, t);
  const replacement = accepted(p)
    ? t("dispatchProposal.alreadyAccepted", "本次请求已受理")
    : stopped?.(p)
    ? t("dispatchProposal.stopped", "已取消本次草案")
    : p.expires_at != null && p.expires_at <= Date.now() / 1000
    ? t("dispatchProposal.expiredDraft", "该草案已失效")
    : "";
  const update = (text: string) =>
    text
      .replace(
        /(^|[。\n，：！]\s*)((?:请(?:在(?:此|上方|下方)?卡片(?:上|中)?|在上方|在下方)?)?点击\s*(?:卡片上的?)?\s*[「“《"【]?)(发布任务|授权并派活|确认派活|确认追加|确认回答|确认续聊|请求打断并追加)([」”》"】]?(?:完成确认)?)(?=[\s。！,，]|$)/g,
        (
          full,
          start: string,
          before: string,
          button: string,
          after: string,
        ) => {
          if (
            button !== "发布任务" &&
            button !== label &&
            !(button === "确认派活" && label === "授权并派活")
          )
            return full;
          return start + (replacement || before + label + after);
        },
      )
      .replace(
        /(^|[.!]\s+)((?:please\s+)?click\s+["“]?)(publish task|allow and dispatch|confirm dispatch|confirm answer|confirm follow-up|confirm addition|request interruption and add instructions)\b(["”]?)/gi,
        (
          full,
          start: string,
          before: string,
          button: string,
          after: string,
        ) => {
          if (
            !["publish task", label.toLowerCase()].includes(
              button.toLowerCase(),
            ) &&
            !(
              button.toLowerCase() === "confirm dispatch" &&
              label === "Allow and dispatch"
            )
          )
            return full;
          return start + (replacement || before + label + after);
        },
      );
  return {
    ...message,
    content: update(message.content),
    contentBlocks: message.contentBlocks?.map((b) =>
      b.type === "text" ? { ...b, content: update(b.content) } : b,
    ),
  };
}
