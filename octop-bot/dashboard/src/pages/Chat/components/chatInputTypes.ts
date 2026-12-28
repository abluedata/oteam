import type { ReactNode } from "react";
import type { ChatAttachment, ChatMessage } from "../hooks/useChat";
import type { AcpSessionMode } from "../../../api/modules/acp";
import type { ResolvedModel } from "../../../api/types";
import type { KnowledgeBase } from "../../../api/modules/knowledgeBases";
import type { SkillSpec } from "../../Agent/Skills/useSkills";
import type { ChatAgentOption } from "./ExpertAgentAvatar";
import type { AgentSubagentSummary } from "../../../api/modules/subagents";
import type { WorkspaceModelAction } from "./ChatModelControls";
import type {
  EnqueueChatItemInput,
  QueuedChatItem,
} from "../hooks/useChatMessageQueue";
import type { HitlSessionPolicy } from "../utils/hitlSessionPolicy";

export interface ChatInputHandle {
  insertQuote: (quote: string) => void;
  setPrefillText: (text: string) => void;
  setPrefillComposer: (text: string, attachments?: ChatAttachment[]) => void;
  focusComposer: () => void;
}

export interface ComposerOptions {
  availableModels?: ResolvedModel[];
  modelPreference?: {
    value: string | null;
    onChange: (model: string | null) => void;
  };
  onRefreshModels?: () => Promise<void>;
  selectedModel?: string | null;
  onModelChange?: (model: string | null) => void;
  reasoningMode?: "auto" | "enabled" | "disabled";
  reasoningEffort?: string | null;
  onReasoningChange?: (
    mode: "auto" | "enabled" | "disabled",
    effort: string | null,
  ) => void;
  conversationMode?: "ask" | "plan" | "craft";
  onConversationModeChange?: (mode: "ask" | "plan" | "craft") => void;
  sessionModes?: AcpSessionMode[];
  sessionMode?: string;
  onSessionModeChange?: (modeId: string) => void;
  smartAvailable?: boolean;
  hitlPolicy?: HitlSessionPolicy;
  onHitlPolicyChange?: (policy: HitlSessionPolicy) => void;
  lockThreadSettings?: boolean;
  availableConnectors?: {
    mcp_server_name: string;
    label: string;
    kind: string;
  }[];
  selectedConnectors?: string[];
  onConnectorsChange?: (names: string[]) => void;
  availableKnowledgeBases?: KnowledgeBase[];
  selectedKnowledgeBaseIds?: string[];
  onKnowledgeBaseIdsChange?: (ids: string[]) => void;
  availableSkills?: SkillSpec[];
}

export interface ChatInputProps extends ComposerOptions {
  messages?: ChatMessage[];
  botName?: string;
  isCoordinationChat?: boolean;
  chiefChat?: boolean;
  handoff?: import("../hooks/useChatAttachments").HandoffInput;
  workspaceModel?: WorkspaceModelAction;
  onSideChat?: (question: string) => void;
  onPublishTask?: (draftText: string) => void;
  onSend: (
    text: string,
    attachments?: ChatAttachment[],
  ) => void | boolean | Promise<boolean>;
  parallelChat?: boolean;
  onQueue?: (
    item: EnqueueChatItemInput,
    defer?: boolean,
  ) => "ok" | "empty" | "full" | Promise<boolean>;
  queuedItems?: QueuedChatItem[];
  onRemoveQueued?: (id: string) => void;
  onReclaimQueued?: (id: string) => QueuedChatItem | null;
  onSteerQueued?: (id: string) => void;
  onCancel: () => void;
  onNewChat?: () => void;
  onUserInput?: () => void;
  browserRecording?: boolean;
  browserReplayBusy?: boolean;
  browserLastRecordingId?: string | null;
  onStartBrowserRecording?: () => void;
  onStopBrowserRecording?: () => void;
  onReplayBrowserRecording?: () => void;
  isStreaming: boolean;
  holdSend?: boolean;
  isTeam?: boolean;
  disabled?: boolean;
  initialText?: string;
  onComposerCleared?: () => void;
  availableAgents?: ChatAgentOption[];
  availableExperts?: ChatAgentOption[];
  availableSubagents?: AgentSubagentSummary[];
  agentId?: string | null;
  threadId?: string | null;
  defaultModel?: string | null;
  contextUsedTokens?: number | null;
  contextControl?: {
    progress?: import("../hooks/contextCompaction").CompactionProgress;
    error?: string;
    blocked: boolean;
    compact: () => void;
  };
  contextMaxTokens?: number;
  decisionSaved?: number;
  managed?: boolean;
  leading?:
    | ReactNode
    | ((submit: (send: ChatInputProps["onSend"]) => void) => ReactNode);
}
