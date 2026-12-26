import type { ChatMessage } from "../hooks/useChat";

export type WorkspaceMountMode = "read" | "write";

export interface DispatchProposalWorkspace {
  workspace_id: string;
  name: string;
  location: string;
  display_path: string;
  alias: string;
  status: "authorized" | "needs_grant" | "unregistered" | "invalid";
  exists: boolean;
  mode: WorkspaceMountMode;
  warning?: "" | "parent_directory";
}

export interface DispatchProposalQuestion {
  id: string;
  label: string;
  options: string[];
  default: string;
}

export interface DispatchProposal {
  proposal_id: string;
  title: string;
  summary: string;
  collaboration: "auto" | "single" | "team";
  workspaces: DispatchProposalWorkspace[];
  questions: DispatchProposalQuestion[];
}

function parseJson(text?: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isDispatchProposalToolName(name?: string): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  for (const prefix of [
    "",
    "MCP Tool ",
    "octop-agents:",
    "octop-agents/",
    "mcp__octop-agents__",
  ]) {
    if (
      trimmed.startsWith(prefix) &&
      trimmed.slice(prefix.length).trim() === "octop_bot_propose_dispatch"
    ) {
      return true;
    }
  }
  return false;
}

export function extractDispatchProposal(
  message: ChatMessage,
): DispatchProposal | null {
  const tool = message.toolData;
  if (
    message.status !== "done" ||
    !isDispatchProposalToolName(tool?.name) ||
    !tool?.output ||
    tool.errorCode ||
    message.errorInfo ||
    tool.returnCode
  ) {
    return null;
  }
  const raw = parseJson(tool.output);
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (
    data.type !== "dispatch_proposal" ||
    typeof data.proposal_id !== "string" ||
    !data.proposal_id ||
    typeof data.title !== "string" ||
    typeof data.summary !== "string"
  ) {
    return null;
  }
  const rawWorkspaces = Array.isArray(data.workspaces) ? data.workspaces : [];
  const workspaces: DispatchProposalWorkspace[] = [];
  for (const item of rawWorkspaces) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const status = entry.status;
    if (
      status !== "authorized" &&
      status !== "needs_grant" &&
      status !== "unregistered" &&
      status !== "invalid"
    ) {
      continue;
    }
    const mode = entry.mode === "read" ? "read" : "write";
    workspaces.push({
      workspace_id:
        typeof entry.workspace_id === "string" ? entry.workspace_id : "",
      name: typeof entry.name === "string" ? entry.name : "",
      location: typeof entry.location === "string" ? entry.location : "",
      display_path:
        typeof entry.display_path === "string" ? entry.display_path : "",
      alias: typeof entry.alias === "string" ? entry.alias : "",
      status,
      exists: Boolean(entry.exists),
      mode,
      warning: entry.warning === "parent_directory" ? "parent_directory" : "",
    });
  }
  const rawQuestions = Array.isArray(data.questions) ? data.questions : [];
  const questions: DispatchProposalQuestion[] = [];
  for (const item of rawQuestions) {
    if (!item || typeof item !== "object") continue;
    const q = item as Record<string, unknown>;
    if (
      typeof q.id !== "string" ||
      typeof q.label !== "string" ||
      !Array.isArray(q.options)
    ) {
      continue;
    }
    const options = q.options.filter(
      (opt): opt is string => typeof opt === "string" && opt.trim().length > 0,
    );
    if (options.length < 2) continue;
    questions.push({
      id: q.id,
      label: q.label,
      options,
      default:
        typeof q.default === "string" && options.includes(q.default)
          ? q.default
          : options[0],
    });
  }
  const collab =
    data.collaboration === "single" || data.collaboration === "team"
      ? data.collaboration
      : "auto";
  return {
    proposal_id: data.proposal_id,
    title: data.title,
    summary: data.summary,
    collaboration: collab,
    workspaces,
    questions,
  };
}

export function separateDispatchProposals(messages: ChatMessage[]) {
  const proposals: DispatchProposal[] = [];
  const remaining = messages.filter((message) => {
    const proposal = extractDispatchProposal(message);
    if (!proposal) return true;
    if (!proposals.some((p) => p.proposal_id === proposal.proposal_id)) {
      proposals.push(proposal);
    }
    return false;
  });
  return { remaining, proposals };
}
