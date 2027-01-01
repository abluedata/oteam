import { Alert, Checkbox, Input, Tag } from "antd";
import { ArrowDown, ArrowUp, ChevronRight, Pause } from "lucide-react";
import type { ExecutionEnginePayload } from "../../../api/modules/executionEngine";
import type {
  AiTeamAvailableRole,
  AiTeamPipelineRole,
  AiTeamRoleEngineSpec,
} from "../../../api/modules/octopBot";
import styles from "../AiTeamWorkspace.module.less";
import { roleSlotLabel, type TaskRoleMeta } from "./modalHelpers";
import { TaskRoleInlineEngineSelect } from "./RoleEngineFields";
import { resolveEffectiveRoleEngineSummary } from "./roleEngineHelpers";

export interface TaskRolesAssignmentSectionProps {
  canEditTaskRoles: boolean;
  isWorking: boolean;
  isPaused: boolean;
  pausingTask: boolean;
  currentRoles: AiTeamPipelineRole[];
  selectableRoles: { agent_id: string; name: string }[];
  selectedRoleIds: string[];
  roleMap: Map<string, TaskRoleMeta>;
  taskRoleEngines: Record<string, AiTeamRoleEngineSpec>;
  catalog: ExecutionEnginePayload | null;
  onPauseTask?: () => Promise<void>;
  onToggleRole: (agentId: string) => void;
  onMoveRole: (idx: number, delta: -1 | 1) => void;
  onChangeRoleEngine: (agentId: string, spec: AiTeamRoleEngineSpec) => void;
}

export function TaskRolesAssignmentSection({
  canEditTaskRoles,
  isWorking,
  isPaused,
  pausingTask,
  currentRoles,
  selectableRoles,
  selectedRoleIds,
  roleMap,
  taskRoleEngines,
  catalog,
  onPauseTask,
  onToggleRole,
  onMoveRole,
  onChangeRoleEngine,
}: TaskRolesAssignmentSectionProps) {
  return (
    <section className={styles.aiRolesSectionCard}>
      <div className={styles.aiRolesSectionHeader}>
        <div className={styles.aiRolesSectionHeading}>
          <span>调整当前任务分工</span>
          {isWorking && <Tag color="processing">执行中</Tag>}
          {isPaused && <Tag color="warning">已暂停</Tag>}
          {!canEditTaskRoles && <Tag>仅查看</Tag>}
        </div>
      </div>

      {!canEditTaskRoles ? (
        <>
          <Alert
            type="info"
            showIcon
            message="当前任务状态或权限不支持调整参与成员，以下为本任务的分工顺序与引擎。"
          />
          <div className={styles.taskRolesOrderList}>
            {currentRoles.map((r, idx) => {
              const eff = resolveEffectiveRoleEngineSummary(
                r,
                catalog?.engine ?? null,
              );
              return (
                <div key={r.agent_id} className={styles.taskRolesOrderRow}>
                  <div className={styles.taskRolesOrderMain}>
                    <span className={styles.taskRolesOrderIndex}>
                      {idx + 1}
                    </span>
                    <span className={styles.taskRolesOrderName}>{r.name}</span>
                    <span className={styles.taskRolesSlotBadge}>
                      {roleSlotLabel(idx, currentRoles.length)}
                    </span>
                    {eff.shortBadge && (
                      <Tag color="purple">{eff.shortBadge}</Tag>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className={styles.taskRolesBody}>
          {isWorking && (
            <div className={styles.taskRolesWorkingBanner}>
              <div className={styles.taskRolesWorkingText}>
                <Pause size={14} style={{ flexShrink: 0 }} />
                <span>AI 正在执行中，请先暂停再调整分工（已有版本不丢失）</span>
              </div>
              {onPauseTask && (
                <button
                  type="button"
                  className={`${styles.btnAmber} ${styles.btnSm}`}
                  disabled={pausingTask}
                  onClick={() => void onPauseTask()}
                >
                  <Pause size={12} />
                  <span>{pausingTask ? "正在暂停…" : "暂停并调整"}</span>
                </button>
              )}
            </div>
          )}

          <div>
            <div className={styles.taskRolesSectionTitle}>
              选择参与的 AI 成员（至少保留 1 位）
            </div>
            <div className={styles.taskRolesChecklist}>
              {selectableRoles.map((r) => {
                const checked = selectedRoleIds.includes(r.agent_id);
                const lockLast = checked && selectedRoleIds.length <= 1;
                return (
                  <Checkbox
                    key={r.agent_id}
                    checked={checked}
                    disabled={isWorking || lockLast}
                    onChange={() => onToggleRole(r.agent_id)}
                  >
                    {r.name}
                  </Checkbox>
                );
              })}
            </div>
          </div>

          <div>
            <div className={styles.taskRolesSectionTitle}>
              执行顺序与本任务引擎（已选 {selectedRoleIds.length} 位）
            </div>
            <div className={styles.taskRolesOrderList}>
              {selectedRoleIds.map((aid, idx) => {
                const meta = roleMap.get(aid);
                const slotText = roleSlotLabel(idx, selectedRoleIds.length);
                return (
                  <div key={aid} className={styles.taskRolesOrderRow}>
                    <div className={styles.taskRolesOrderMain}>
                      <span className={styles.taskRolesOrderIndex}>
                        {idx + 1}
                      </span>
                      <span className={styles.taskRolesOrderName}>
                        {meta?.name || aid}
                      </span>
                      <span className={styles.taskRolesSlotBadge}>
                        {slotText}
                      </span>
                    </div>
                    <div
                      className={styles.taskRolesOrderBtns}
                      style={{ display: "flex", alignItems: "center", gap: 6 }}
                    >
                      <TaskRoleInlineEngineSelect
                        role={meta}
                        override={taskRoleEngines[aid]}
                        disabled={isWorking}
                        catalog={catalog}
                        onChange={(spec) => onChangeRoleEngine(aid, spec)}
                      />
                      <button
                        type="button"
                        className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                        aria-label={`上移 ${meta?.name || aid}`}
                        disabled={isWorking || idx === 0}
                        onClick={() => onMoveRole(idx, -1)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                        aria-label={`下移 ${meta?.name || aid}`}
                        disabled={
                          isWorking || idx === selectedRoleIds.length - 1
                        }
                        onClick={() => onMoveRole(idx, 1)}
                      >
                        <ArrowDown size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export interface NewTaskAdvancedRolesSectionProps {
  sop?: boolean;
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  customTitle: string;
  onCustomTitleChange: (next: string) => void;
  availableRoles: AiTeamAvailableRole[];
  selectedRoleIds: string[];
  roleMap: Map<string, AiTeamAvailableRole>;
  taskRoleEngines: Record<string, AiTeamRoleEngineSpec>;
  catalog: ExecutionEnginePayload | null;
  onToggleRole: (agentId: string) => void;
  onMoveRole: (idx: number, delta: -1 | 1) => void;
  onChangeRoleEngine: (agentId: string, spec: AiTeamRoleEngineSpec) => void;
}

export function NewTaskAdvancedRolesSection({
  sop,
  advancedOpen,
  onToggleAdvanced,
  customTitle,
  onCustomTitleChange,
  availableRoles,
  selectedRoleIds,
  roleMap,
  taskRoleEngines,
  catalog,
  onToggleRole,
  onMoveRole,
  onChangeRoleEngine,
}: NewTaskAdvancedRolesSectionProps) {
  return (
    <div
      style={{
        borderRadius: 10,
        border: "1px solid var(--fn-border-primary, #e5e7eb)",
        background: "var(--fn-bg-secondary, #f7f8fa)",
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        aria-expanded={advancedOpen}
        onClick={onToggleAdvanced}
        style={{
          width: "100%",
          padding: "8px 12px",
          border: "none",
          background: "transparent",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 12,
          fontWeight: 600,
          color: "var(--fn-text-secondary, #4b5563)",
          cursor: "pointer",
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <ChevronRight
            size={13}
            style={{
              transform: advancedOpen ? "rotate(90deg)" : "rotate(0deg)",
              transition: "transform 180ms ease",
            }}
          />
          {sop
            ? "可选设置（自定义任务标题）"
            : "可选设置（自定义任务标题 / 调整 AI 成员顺序与引擎）"}
        </span>
        <span style={{ color: "var(--fn-color-brand, #4f46e5)" }}>
          {advancedOpen ? "收起" : "展开"}
        </span>
      </button>

      {advancedOpen && (
        <div
          style={{
            padding: "10px 12px 12px",
            borderTop: "1px solid var(--fn-border-secondary, #f3f4f6)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>
              自定义任务标题（留空则自动根据内容提炼）
            </div>
            <Input
              placeholder="例如：客户 A 会员积分系统方案"
              value={customTitle}
              onChange={(e) => onCustomTitleChange(e.target.value)}
            />
          </div>
          {!sop && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 6 }}>
                参与的 AI 成员、顺序与引擎（已选 {selectedRoleIds.length} 个）
              </div>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 6,
                  marginBottom: 8,
                }}
              >
                {availableRoles.map((r) => (
                  <Checkbox
                    key={r.agent_id}
                    checked={selectedRoleIds.includes(r.agent_id)}
                    onChange={() => onToggleRole(r.agent_id)}
                  >
                    {r.name}
                  </Checkbox>
                ))}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {selectedRoleIds.map((aid, idx) => {
                  const meta = roleMap.get(aid);
                  return (
                    <div
                      key={aid}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "5px 8px",
                        borderRadius: 8,
                        background: "var(--fn-bg-primary, #ffffff)",
                        border: "1px solid var(--fn-border-secondary, #e5e7eb)",
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 500 }}>
                        {idx + 1}. {meta?.name || aid}{" "}
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--fn-text-tertiary, #6b7280)",
                          }}
                        >
                          ({roleSlotLabel(idx, selectedRoleIds.length)})
                        </span>
                      </span>
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <TaskRoleInlineEngineSelect
                          role={meta}
                          override={taskRoleEngines[aid]}
                          catalog={catalog}
                          onChange={(spec) => onChangeRoleEngine(aid, spec)}
                        />
                        <ArrowUp
                          size={13}
                          style={{ cursor: "pointer" }}
                          onClick={() => onMoveRole(idx, -1)}
                        />
                        <ArrowDown
                          size={13}
                          style={{ cursor: "pointer" }}
                          onClick={() => onMoveRole(idx, 1)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
