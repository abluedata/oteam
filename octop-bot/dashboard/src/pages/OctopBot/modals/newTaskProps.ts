import type {
  aiTeamApi,
  AiTeamUser,
  AiTeamAvailableRole,
  AiTeamCodeSource,
  SopTemplate,
} from "../../../api/modules/octopBot";
import type { TaskChatSource } from "../../../api/modules/octopBot/controlledGoals";
import type { ToastFn } from "./modalHelpers";

export interface NewTaskModalPrefill {
  project_id?: string;
  name?: string;
  goal?: string;
  input_content?: string;
  sop_template_id?: string | null;
}

export interface NewTaskModalProps {
  open: boolean;
  onClose: () => void;
  currentUserId?: number;
  users?: AiTeamUser[];
  availableRoles: AiTeamAvailableRole[];
  codeSources?: AiTeamCodeSource[];
  sopTemplates?: SopTemplate[];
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
