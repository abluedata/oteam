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
  task_access?: boolean;
  mode: WorkspaceMountMode;
  warning?: "" | "parent_directory";
}

export function taskAccess(ws: DispatchProposalWorkspace) {
  return (
    ws.status === "needs_grant" &&
    ws.task_access === true &&
    ws.exists &&
    !!ws.workspace_id
  );
}

export interface DispatchProposalQuestion {
  id: string;
  label: string;
  options: string[];
  default: string;
}

export interface DispatchProposal {
  proposal_id: string;
  version?: number;
  expires_at?: number;
  action?: "create" | "append" | "reply" | "reopen";
  task_id?: string;
  task_title?: string;
  question_text?: string;
  interrupt?: boolean;
  original_text?: string;
  materials?: string;
  image_count?: number;
  text_filename?: string;
  public_sources?: string[];
  experts?: { agent_id: string; name: string; runner?: string }[];
  runner?: string;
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

export function chiefToolName(name?: string) {
  return name
    ?.trim()
    .replace(
      /^(?:MCP Tool\s+)?(?:octop-agents[:/]|mcp__octop-agents__)?\s*/,
      "",
    );
}

export function isTaskMutationTool(name?: string): boolean {
  return [
    "octop_bot_delegate",
    "octop_bot_tell_task",
    "octop_bot_reply_task",
  ].includes(chiefToolName(name) ?? "");
}

export function extractDispatchProposal(
  message: ChatMessage,
): DispatchProposal | null {
  const tool = message.toolData;
  if (
    message.status !== "done" ||
    (chiefToolName(tool?.name) !== "octop_bot_propose_dispatch" &&
      !isTaskMutationTool(tool?.name)) ||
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
    const mode = entry.mode === "write" ? "write" : "read";
    workspaces.push({
      workspace_id:
        typeof entry.workspace_id === "string" ? entry.workspace_id : "",
      name: typeof entry.name === "string" ? entry.name : "",
      location: typeof entry.location === "string" ? entry.location : "",
      display_path:
        typeof entry.display_path === "string" ? entry.display_path : "",
      alias: typeof entry.alias === "string" ? entry.alias : "",
      status,
      exists: entry.exists === true,
      task_access: entry.task_access === true,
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
  const experts = Array.isArray(data.experts)
    ? data.experts.flatMap((item) => {
        if (
          !item ||
          typeof item.agent_id !== "string" ||
          typeof item.name !== "string"
        )
          return [];
        return [
          {
            agent_id: item.agent_id,
            name: item.name,
            runner: typeof item.runner === "string" ? item.runner : "",
          },
        ];
      })
    : [];
  return {
    proposal_id: data.proposal_id,
    version: typeof data.version === "number" ? data.version : undefined,
    expires_at:
      typeof data.expires_at === "number" ? data.expires_at : undefined,
    action:
      data.action === "create" ||
      data.action === "append" ||
      data.action === "reply" ||
      data.action === "reopen"
        ? data.action
        : undefined,
    interrupt: data.interrupt === true,
    task_id: typeof data.task_id === "string" ? data.task_id : undefined,
    task_title:
      typeof data.task_title === "string" ? data.task_title : undefined,
    question_text:
      typeof data.question_text === "string" ? data.question_text : undefined,
    original_text:
      typeof data.original_text === "string" ? data.original_text : undefined,
    text_filename:
      typeof data.text_filename === "string" ? data.text_filename : undefined,
    image_count:
      typeof data.image_count === "number" &&
      Number.isInteger(data.image_count) &&
      data.image_count > 0 &&
      data.image_count <= 4
        ? data.image_count
        : undefined,
    public_sources: Array.isArray(data.public_sources)
      ? data.public_sources
          .filter((target): target is string => typeof target === "string")
          .slice(0, 3)
      : undefined,
    materials: [
      typeof data.materials === "string"
        ? data.materials.replace(/^\{[^\n]*\}\n/, "")
        : "",
      typeof data.parent_result === "string" ? data.parent_result : "",
    ]
      .filter(Boolean)
      .join("\n"),
    runner: typeof data.runner === "string" ? data.runner : undefined,
    experts,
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
