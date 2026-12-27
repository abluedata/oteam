import type {
  aiTeamApi,
  AiTeamUser,
  AiTeamAvailableRole,
  AiTeamCodeSource,
} from "../../../api/modules/octopBot";
import type { TaskChatSource } from "../../../api/modules/octopBot/controlledGoals";
import type { ToastFn } from "./modalHelpers";

export interface NewTaskModalPrefill {
  project_id?: string;
  name?: string;
  goal?: string;
  input_content?: string;
}

export interface NewTaskModalProps {
  open: boolean;
  onClose: () => void;
  currentUserId?: number;
  users?: AiTeamUser[];
  availableRoles: AiTeamAvailableRole[];
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  activeTeamId?: string | null;
  projects?: string[];
  prefill?: NewTaskModalPrefill | null;
  defaultControlled?: boolean;
  chatPublication?: {
    source: () => Promise<TaskChatSource>;
    created: (source: TaskChatSource, id?: string) => Promise<void>;
  };
  onControlledCreated?: (result: {
    target_id: string;
    goal: string;
  }) => void | Promise<void>;
  onCreated?: (
    bundle: Awaited<ReturnType<typeof aiTeamApi.createTask>>,
  ) => void;
  toast: ToastFn;
}
