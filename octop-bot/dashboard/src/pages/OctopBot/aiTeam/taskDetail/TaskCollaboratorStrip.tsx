import { Users, X } from "lucide-react";
import type {
  AiTeamCodeSource,
  AiTeamCollaborator,
  AiTeamTaskSummary,
  AiTeamUser,
} from "../../../../api/modules/octopBot";
import type { ToastFn } from "../../TeamAndRoleModals";
import {
  CodeSourcePicker,
  type CodeSourceSelection,
} from "../CodeSourcePicker";
import { HumanAvatar } from "../TaskBoardView";
import {
  collaboratorChipMeta,
  type TaskDetailOpenMenu,
} from "./taskDetailHelpers";
import styles from "../../AiTeamWorkspace.module.less";

export interface TaskCollaboratorStripProps {
  activeGroup: AiTeamTaskSummary | null;
  stage: string | undefined;
  canManage: boolean;
  collabs: AiTeamCollaborator[];
  inviteCandidates: AiTeamUser[];
  boundCodeValue: CodeSourceSelection | null;
  canEditCodeBinding: boolean;
  openMenu: TaskDetailOpenMenu;
  onToggleMenu: (menu: Exclude<TaskDetailOpenMenu, null>) => void;
  onCloseMenu: () => void;
  onInviteCollaborator: (userId: number) => Promise<void>;
  onRemoveCollaborator: (userId: number) => Promise<void>;
  activeTeamId?: string | null;
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  onBindCodeSource?: (next: CodeSourceSelection | null) => Promise<void>;
  toast?: ToastFn;
}

export function TaskCollaboratorStrip({
  activeGroup,
  stage,
  canManage,
  collabs,
  inviteCandidates,
  boundCodeValue,
  canEditCodeBinding,
  openMenu,
  onToggleMenu,
  onCloseMenu,
  onInviteCollaborator,
  onRemoveCollaborator,
  activeTeamId,
  codeSources,
  onCodeSourcesChanged,
  onBindCodeSource,
  toast,
}: TaskCollaboratorStripProps) {
  if (!activeGroup) return null;

  return (
    <div className={styles.collabStrip}>
      <span className={styles.stripLabel}>
        <Users size={13} />
        <span>参与人：</span>
      </span>

      {collabs.length === 0 && (
        <span style={{ color: "var(--text-muted)" }}>
          暂未添加参与人，可邀请同事一起看方案和提修改意见
        </span>
      )}

      {collabs.map((c) => {
        const { chipCls, statusText } = collaboratorChipMeta(c.status);
        return (
          <div
            key={c.user_id}
            className={`${styles.collabChip} ${chipCls}`}
            title={c.focus}
          >
            <HumanAvatar
              userId={c.user_id}
              name={c.user_name}
              roleTitle={c.role_title}
            />
            <span>
              <strong>{c.user_name}</strong> · {statusText}
            </span>
            {canManage && stage !== "approved" && (
              <button
                type="button"
                className={styles.chipCloseBtn}
                title="移出参与人"
                onClick={() => void onRemoveCollaborator(c.user_id)}
              >
                <X size={12} />
              </button>
            )}
          </div>
        );
      })}

      {canManage && stage !== "approved" && inviteCandidates.length > 0 && (
        <div style={{ position: "relative" }}>
          <button
            type="button"
            className={styles.miniBtn}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMenu("invite");
            }}
          >
            + 邀请同事
          </button>
          {openMenu === "invite" && (
            <div
              className={styles.popoverMenu}
              style={{ top: "calc(100% + 6px)", left: 0, width: 240 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: "var(--text-muted)",
                  padding: "4px 8px",
                }}
              >
                邀请同事一起看方案和提修改意见
              </div>
              {inviteCandidates.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  className={styles.dropdownItem}
                  onClick={() => {
                    onCloseMenu();
                    void onInviteCollaborator(cand.id);
                  }}
                >
                  <HumanAvatar
                    userId={cand.id}
                    name={cand.display_name || cand.username}
                  />
                  <span style={{ flex: 1 }}>
                    <strong>{cand.display_name || cand.username}</strong> ·{" "}
                    {cand.role_title || cand.job_title}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {(boundCodeValue || canEditCodeBinding) && (
        <div
          style={{
            marginLeft: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            maxWidth: "100%",
          }}
        >
          <CodeSourcePicker
            compact
            confirmUnbind
            allowQuickClear={false}
            activeTeamId={activeTeamId}
            value={boundCodeValue}
            boundSummary={activeGroup.code_source ?? null}
            sources={codeSources}
            onSourcesChanged={onCodeSourcesChanged}
            onChange={(next) => {
              if (onBindCodeSource) {
                return onBindCodeSource(next);
              }
              return undefined;
            }}
            disabled={!canEditCodeBinding}
            placeholderLabel="关联代码"
            toast={toast ?? (() => {})}
          />
          {activeGroup.code_source?.subdirectory && (
            <span
              style={{
                fontSize: 11.5,
                color: "var(--text-muted)",
                whiteSpace: "nowrap",
              }}
            >
              /{activeGroup.code_source.subdirectory}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
