import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Input, Modal, Space, Tag } from "antd";
import { Play, Plus, Sparkles } from "lucide-react";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamPipelineRole,
  type AiTeamPipelineStage,
  type AiTeamRoleEngineSpec,
} from "../../../api/modules/octopBot";
import { octopAgentsApi } from "../../../api/modules/octopAgents";
import { useAgent } from "../../../context/AgentContext";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { navAllowed } from "../../../utils/permissions";
import styles from "../AiTeamWorkspace.module.less";
import {
  buildSelectableTaskRoles,
  buildTaskRoleMap,
  movePipelineRoleId,
  resolveInitialTaskRoleIds,
  togglePipelineRoleId,
  type ToastFn,
} from "./modalHelpers";
import {
  RoleDefaultEngineTag,
  TeamRoleEngineEditor,
  useExecutionEngineCatalog,
} from "./RoleEngineFields";
import {
  buildTaskRoleEnginesMap,
  INHERIT_ROLE_ENGINE,
  normalizeRoleEngineSpec,
} from "./roleEngineHelpers";
import { TaskRolesAssignmentSection } from "./TaskRolesAssignmentSection";

const EMPTY_PIPELINE_ROLES: AiTeamPipelineRole[] = [];

function sameRoleOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function extractInitialTaskEngines(
  roles: AiTeamPipelineRole[],
): Record<string, AiTeamRoleEngineSpec> {
  const out: Record<string, AiTeamRoleEngineSpec> = {};
  for (const r of roles) {
    if (r.task_engine && r.task_engine.mode !== "inherit") {
      out[r.agent_id] = normalizeRoleEngineSpec(r.task_engine);
    }
  }
  return out;
}

export interface TaskRoleAssignmentContext {
  taskId: string;
  taskName: string;
  stage?: AiTeamPipelineStage;
  currentRoles: AiTeamPipelineRole[];
  canEditTaskRoles: boolean;
  pausingTask?: boolean;
  resumingTask?: boolean;
  onPauseTask?: () => Promise<void>;
  onSaveRoles: (
    memberAgentIds: string[],
    options?: {
      resumeAfterSave?: boolean;
      roleEngines?: Record<string, AiTeamRoleEngineSpec>;
    },
  ) => Promise<void>;
}

export interface TeamAndTaskRolesModalProps {
  open: boolean;
  onClose: () => void;
  roles: AiTeamAvailableRole[];
  activeTeamId?: string | null;
  hasRunningTask?: boolean;
  taskContext?: TaskRoleAssignmentContext | null;
  onCreateNativeBot: () => void;
  onCreateManagedBot: () => void;
  onChanged: () => void;
  toast: ToastFn;
}

export function TeamAndTaskRolesModal({
  open,
  onClose,
  roles,
  activeTeamId,
  hasRunningTask = false,
  taskContext = null,
  onCreateNativeBot,
  onCreateManagedBot,
  onChanged,
  toast,
}: TeamAndTaskRolesModalProps) {
  const user = useCurrentUser();
  const { refresh: refreshAgents } = useAgent();
  const canCreate = navAllowed(user, "experts");
  const engineCatalog = useExecutionEngineCatalog(open);

  const [editing, setEditing] = useState<AiTeamAvailableRole | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("");
  const [roleEngine, setRoleEngine] =
    useState<AiTeamRoleEngineSpec>(INHERIT_ROLE_ENGINE);
  const [savingRole, setSavingRole] = useState(false);

  const hasTaskContext = Boolean(taskContext);
  const taskId = taskContext?.taskId;
  const stage = taskContext?.stage;
  const isWorking =
    stage === "planning" || stage === "executing" || stage === "checking";
  const isPaused = stage === "paused";
  const currentRoles = taskContext?.currentRoles ?? EMPTY_PIPELINE_ROLES;

  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [taskRoleEngines, setTaskRoleEngines] = useState<
    Record<string, AiTeamRoleEngineSpec>
  >({});
  const [savingMode, setSavingMode] = useState<null | "save" | "resume">(null);
  const rolesCustomizedRef = useRef(false);
  const prevOpenTaskKeyRef = useRef<string>("");

  useEffect(() => {
    if (!open) {
      prevOpenTaskKeyRef.current = "";
      rolesCustomizedRef.current = false;
      setEditing(null);
      setSavingMode(null);
      return;
    }
    const openKey = taskId ?? "__team__";
    const nextIds = hasTaskContext
      ? resolveInitialTaskRoleIds(currentRoles, roles)
      : [];
    if (prevOpenTaskKeyRef.current !== openKey) {
      prevOpenTaskKeyRef.current = openKey;
      rolesCustomizedRef.current = false;
      setEditing(null);
      setSavingMode(null);
      setSelectedRoleIds((prev) =>
        sameRoleOrder(prev, nextIds) ? prev : nextIds,
      );
      setTaskRoleEngines(
        hasTaskContext ? extractInitialTaskEngines(currentRoles) : {},
      );
    } else if (!rolesCustomizedRef.current) {
      setSelectedRoleIds((prev) =>
        sameRoleOrder(prev, nextIds) ? prev : nextIds,
      );
      setTaskRoleEngines(
        hasTaskContext ? extractInitialTaskEngines(currentRoles) : {},
      );
    }
  }, [open, hasTaskContext, taskId, currentRoles, roles]);

  const roleMap = useMemo(
    () => buildTaskRoleMap(currentRoles, roles),
    [roles, currentRoles],
  );
  const selectableRoles = useMemo(
    () => buildSelectableTaskRoles(roles, currentRoles),
    [roles, currentRoles],
  );
  const selectedSet = useMemo(
    () => new Set(selectedRoleIds),
    [selectedRoleIds],
  );

  const openEdit = (r: AiTeamAvailableRole) => {
    setEditing(r);
    setName(r.name);
    setDesc(r.description);
    setPrompt(r.system_prompt);
    setModel(r.default_model);
    setRoleEngine(normalizeRoleEngineSpec(r.team_engine));
  };

  const handleSaveRole = async () => {
    if (!editing) return;
    setSavingRole(true);
    try {
      const nextName = name.trim() || editing.name;
      if (editing.is_preset) {
        await aiTeamApi.updatePresetRole(editing.agent_id, {
          name: nextName,
          description: desc.trim(),
          system_prompt: prompt,
          default_model: model.trim(),
          team_id: activeTeamId ?? null,
        });
      } else {
        await octopAgentsApi.updateRole(editing.agent_id, {
          name: nextName,
          description: desc.trim() || null,
          system_prompt: prompt,
          default_model: model.trim() || null,
        });
        await refreshAgents({ silent: true, force: true });
      }
      const prevEngine = normalizeRoleEngineSpec(editing.team_engine);
      const nextEngine = normalizeRoleEngineSpec(roleEngine);
      const engineChanged =
        prevEngine.mode !== nextEngine.mode ||
        prevEngine.runner !== nextEngine.runner ||
        prevEngine.model !== nextEngine.model ||
        prevEngine.thought_level !== nextEngine.thought_level;
      if (engineChanged) {
        await aiTeamApi.updateRoleEngine(editing.agent_id, {
          ...nextEngine,
          team_id: activeTeamId ?? null,
        });
      }
      toast(
        hasRunningTask
          ? `已更新 AI 成员「${nextName}」，暂停并继续当前任务或下次改稿时生效`
          : `已更新 AI 成员「${nextName}」`,
        "success",
      );
      setEditing(null);
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "更新失败", "error");
    } finally {
      setSavingRole(false);
    }
  };

  const toggleRole = (agentId: string) => {
    if (!taskContext?.canEditTaskRoles || isWorking) return;
    rolesCustomizedRef.current = true;
    setSelectedRoleIds((prev) => togglePipelineRoleId(prev, agentId, 1));
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    if (!taskContext?.canEditTaskRoles || isWorking) return;
    rolesCustomizedRef.current = true;
    setSelectedRoleIds((prev) => movePipelineRoleId(prev, idx, delta));
  };

  const changeTaskRoleEngine = (
    agentId: string,
    spec: AiTeamRoleEngineSpec,
  ) => {
    if (!taskContext?.canEditTaskRoles || isWorking) return;
    rolesCustomizedRef.current = true;
    setTaskRoleEngines((prev) => ({ ...prev, [agentId]: spec }));
  };

  const handleSubmitTaskRoles = async (resumeAfterSave: boolean) => {
    if (
      !taskContext ||
      !taskContext.canEditTaskRoles ||
      isWorking ||
      selectedRoleIds.length === 0 ||
      savingMode
    ) {
      return;
    }
    setSavingMode(resumeAfterSave ? "resume" : "save");
    try {
      const roleEngines = buildTaskRoleEnginesMap(
        selectedRoleIds,
        taskRoleEngines,
        true,
      );
      await taskContext.onSaveRoles(selectedRoleIds, {
        resumeAfterSave,
        roleEngines,
      });
      onClose();
    } finally {
      setSavingMode(null);
    }
  };

  const canSubmitTask = Boolean(
    taskContext && taskContext.canEditTaskRoles && !isWorking,
  );
  const resumingTask = Boolean(taskContext?.resumingTask);
  const pausingTask = Boolean(taskContext?.pausingTask);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={
        taskContext
          ? `团队 AI 成员分工 · ${taskContext.taskName}`
          : "团队 AI 成员分工"
      }
      width={680}
      footer={
        canSubmitTask ? (
          <div className={styles.taskRolesFooter}>
            <span className={styles.aiRolesFooterHint}>
              顺序与本任务引擎仅影响当前任务；成员分工说明与默认引擎对团队通用
            </span>
            <div className={styles.taskRolesFooterActions}>
              <button
                type="button"
                className={styles.btnSecondary}
                disabled={savingMode !== null}
                onClick={onClose}
              >
                取消
              </button>
              {isPaused ? (
                <>
                  <button
                    type="button"
                    className={styles.btnSecondary}
                    disabled={
                      selectedRoleIds.length === 0 ||
                      savingMode !== null ||
                      resumingTask
                    }
                    onClick={() => void handleSubmitTaskRoles(false)}
                  >
                    {savingMode === "save" ? "保存中…" : "仅保存"}
                  </button>
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    disabled={
                      selectedRoleIds.length === 0 ||
                      savingMode !== null ||
                      resumingTask
                    }
                    onClick={() => void handleSubmitTaskRoles(true)}
                  >
                    <Play size={13} />
                    <span>
                      {savingMode === "resume" || resumingTask
                        ? "正在继续…"
                        : "保存并继续"}
                    </span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={styles.btnPrimary}
                  disabled={selectedRoleIds.length === 0 || savingMode !== null}
                  onClick={() => void handleSubmitTaskRoles(false)}
                >
                  {savingMode === "save" ? "保存中…" : "保存分工"}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className={styles.taskRolesFooter}>
            <button
              type="button"
              className={styles.btnSecondary}
              style={{ marginLeft: "auto" }}
              onClick={onClose}
            >
              关闭
            </button>
          </div>
        )
      }
    >
      <div className={styles.aiRolesModalBody}>
        {taskContext && (
          <TaskRolesAssignmentSection
            canEditTaskRoles={taskContext.canEditTaskRoles}
            isWorking={isWorking}
            isPaused={isPaused}
            pausingTask={pausingTask}
            currentRoles={currentRoles}
            selectableRoles={selectableRoles}
            selectedRoleIds={selectedRoleIds}
            roleMap={roleMap}
            taskRoleEngines={taskRoleEngines}
            catalog={engineCatalog}
            onPauseTask={taskContext.onPauseTask}
            onToggleRole={toggleRole}
            onMoveRole={moveRole}
            onChangeRoleEngine={changeTaskRoleEngine}
          />
        )}

        <section className={styles.aiRolesSectionCard}>
          <div className={styles.aiRolesSectionHeader}>
            <div className={styles.aiRolesSectionHeading}>
              <span>团队 AI 成员分工说明</span>
              <Tag>{roles.length} 位</Tag>
            </div>
            {canCreate && (
              <Space size={6}>
                <Button
                  type="primary"
                  size="small"
                  icon={<Plus size={14} />}
                  onClick={() => {
                    onClose();
                    onCreateNativeBot();
                  }}
                >
                  新增 AI 成员
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    onClose();
                    onCreateManagedBot();
                  }}
                >
                  + 外部助手
                </Button>
              </Space>
            )}
          </div>

          <Alert
            type="info"
            showIcon
            message={
              taskContext
                ? "可为不同角色指定不同的默认执行引擎（如 Antigravity 规划、Pi 执行、Codex 检查），也可在上方针对本任务临时覆盖。"
                : "团队任务支持为每位 AI 成员绑定独立的默认执行引擎（Antigravity / Codex / Pi / 内置 API 模型），在具体任务中也可临时覆盖。"
            }
          />

          <div className={styles.aiRolesRoleList}>
            {roles.map((r) => {
              const isEditing = editing?.agent_id === r.agent_id;
              const isSelectedInTask =
                Boolean(taskContext) && selectedSet.has(r.agent_id);
              return (
                <div
                  key={r.agent_id}
                  className={`${styles.aiRolesRoleCard} ${
                    isEditing ? styles.aiRolesRoleCardActive : ""
                  }`}
                >
                  <div className={styles.aiRolesSectionHeader}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        flexWrap: "wrap",
                      }}
                    >
                      <Sparkles
                        size={15}
                        color="var(--fn-color-brand, #4f46e5)"
                      />
                      <strong style={{ fontSize: 14 }}>{r.name}</strong>
                      {r.is_preset && <Tag color="blue">默认</Tag>}
                      <RoleDefaultEngineTag role={r} catalog={engineCatalog} />
                      {isSelectedInTask && (
                        <Tag color="geekblue">本任务已参与</Tag>
                      )}
                    </div>
                    {isEditing ? (
                      <Button size="small" onClick={() => setEditing(null)}>
                        收起
                      </Button>
                    ) : (
                      <Button size="small" onClick={() => openEdit(r)}>
                        修改分工说明
                      </Button>
                    )}
                  </div>

                  {r.description && (
                    <div className={styles.aiRolesRoleDesc}>
                      {r.description}
                    </div>
                  )}

                  {isEditing && (
                    <div className={styles.aiRolesInlineForm}>
                      <div>
                        <div className={styles.aiRolesFieldLabel}>名称</div>
                        <Input
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </div>
                      <div>
                        <div className={styles.aiRolesFieldLabel}>职责说明</div>
                        <Input
                          value={desc}
                          onChange={(e) => setDesc(e.target.value)}
                        />
                      </div>
                      <div>
                        <div className={styles.aiRolesFieldLabel}>
                          工作要求说明
                        </div>
                        <Input.TextArea
                          rows={4}
                          placeholder="说明这位 AI 成员重点关注什么、输出什么格式…"
                          value={prompt}
                          onChange={(e) => setPrompt(e.target.value)}
                        />
                      </div>
                      <TeamRoleEngineEditor
                        role={r}
                        value={roleEngine}
                        onChange={setRoleEngine}
                        defaultModel={model}
                        onDefaultModelChange={setModel}
                        catalog={engineCatalog}
                      />
                      <div className={styles.aiRolesInlineActions}>
                        <Button size="small" onClick={() => setEditing(null)}>
                          取消
                        </Button>
                        <Button
                          size="small"
                          type="primary"
                          loading={savingRole}
                          onClick={() => void handleSaveRole()}
                        >
                          保存
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </Modal>
  );
}
