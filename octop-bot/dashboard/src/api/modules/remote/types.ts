export type Scope = {
  target_type: "team_task" | "thread" | "group" | "assistant" | "account";
  target_id: string;
};

export type Target = Scope & {
  title: string;
  run_id?: string;
  status: string;
  capabilities: string[];
  pending_count?: number;
  updated_at?: number | string | null;
  is_follow_up?: boolean;
  parent_task_id?: string;
};

export type Pending = {
  node_id?: string;
  pending_id: string;
  kind: "prototype" | "execution" | "decision" | "delivery";
  seat_id: string;
  assignee_id: number;
  revision: number;
  summary: string;
  expires_at: number;
  requirements_version?: number;
  confirmed_at?: number;
};

export type Command = Scope & {
  reviewed_appends?: string[];
  command_id: string;
  kind: string;
  run_id?: string;
  generation?: number;
  requirements_version?: number;
  text?: string;
  pending_id?: string;
  revision?: number;
  seat_id?: string;
};

type Run = Scope & {
  run_id: string;
  generation: number;
  requirements_version: number;
  status: string;
};

export type Receipt = Run & {
  command_id: string;
  kind: string;
  received_at: number;
};
type Stream = Run & { stream_id: string; epoch: number };
export type RemoteEvent = Stream & {
  seq: number;
  kind: string;
  message_id: string;
  speaker_id: string;
  offset: number;
  delta: string;
  pending?: Pending;
};
export type Snapshot = Stream & {
  server_timezone?: string;
  review_required?: boolean;
  review_append_ids?: string[];
  through_seq: number;
  pending: Pending[];
  confirmations?: Pending[];
  rejections?: (Pending & {
    requirements_version: number;
    rejected_at: number;
  })[];
  steps: {
    step_id: string;
    node_id: string;
    error?: string;
    status: string;
    generation: number;
    requirements_version: number;
  }[];
  appends: {
    command_id: string;
    text: string;
    requirements_version: number;
    applied_step_id: string;
  }[];
  messages: { message_id: string; speaker_id: string; text: string }[];
  capabilities?: string[];
};

export type RemoteApi = {
  snapshot(
    target: Target,
    preview?: (head: Snapshot) => void,
  ): Promise<Snapshot>;
  subscribe(
    target: Target,
    snapshot: Snapshot,
    event: (e: RemoteEvent) => void,
    error: (reason: unknown) => void,
  ): () => void;
  command(command: Command): Promise<Receipt>;
  lookup(target: Target, commandId: string): Promise<Receipt | null>;
};

export function scopeOf({ target_type, target_id }: Scope): Scope {
  return { target_type, target_id };
}

export function isFollowUp(target: Target) {
  return (
    target.target_type === "team_task" &&
    !!(target.is_follow_up || target.parent_task_id)
  );
}

export function sameScope(a: Scope, b: Scope) {
  return a.target_type === b.target_type && a.target_id === b.target_id;
}

export function statusOf(error: unknown) {
  return Number((error as { status?: number })?.status || 0);
}

export function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
