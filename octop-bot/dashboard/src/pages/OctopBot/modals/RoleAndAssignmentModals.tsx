import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Input,
  Modal,
  Space,
  Tag,
} from "antd";
import { ArrowDown, ArrowUp, Pause, Play, Plus, Sparkles } from "lucide-react";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamPipelineRole,
  type AiTeamPipelineStage,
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
  roleSlotLabel,
  togglePipelineRoleId,
  type ToastFn,
} from "./modalHelpers";

export interface RoleLibraryDrawerProps {
  open: boolean;
  onClose: () => void;
  roles: AiTeamAvailableRole[];
  activeTeamId?: string | null;
  hasRunningTask?: boolean;
  onCreateNativeBot: () => void;
  onCreateManagedBot: () => void;
  onChanged: () => void;
  toast: ToastFn;
}

export function RoleLibraryDrawer({
  open,
  onClose,
  roles,
  activeTeamId,
  hasRunningTask = false,
  onCreateNativeBot,
  onCreateManagedBot,
  onChanged,
  toast,
}: RoleLibraryDrawerProps) {
  const user = useCurrentUser();
  const { refresh: refreshAgents } = useAgent();
  const canCreate = navAllowed(user, "experts");
  const [editing, setEditing] = useState<AiTeamAvailableRole | null>(null);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("");
  const [saving, setSaving] = useState(false);

  const openEdit = (r: AiTeamAvailableRole) => {
    setEditing(r);
    setName(r.name);
    setDesc(r.description);
    setPrompt(r.system_prompt);
    setModel(r.default_model);
  };

  const handleSave = async () => {
    if (!editing) return;
    setSaving(true);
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
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="团队 AI 成员分工"
      width={520}
      extra={
        canCreate ? (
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
        ) : null
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Alert
          type="info"
          showIcon
          message="团队任务默认由「规划 AI → 执行 AI → 检查 AI」配合完成，也可按需自定义工作说明。"
        />
        {roles.map((r) => (
          <div
            key={r.agent_id}
            style={{
              padding: "12px 14px",
              borderRadius: 12,
              border: "1px solid var(--fn-border-primary, #e5e7eb)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Sparkles size={15} color="var(--fn-color-brand, #4f46e5)" />
                <strong style={{ fontSize: 14 }}>{r.name}</strong>
                {r.is_preset && <Tag color="blue">默认</Tag>}
              </div>
              <Button size="small" onClick={() => openEdit(r)}>
                修改分工说明
              </Button>
            </div>
            {r.description && (
              <div style={{ fontSize: 12.5, opacity: 0.78 }}>
                {r.description}
              </div>
            )}
          </div>
        ))}
      </div>

      <Modal
        open={Boolean(editing)}
        onCancel={() => setEditing(null)}
        onOk={() => void handleSave()}
        confirmLoading={saving}
        title={`修改 AI 成员 · ${editing?.name ?? ""}`}
        okText="保存"
      >
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>名称</div>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>职责说明</div>
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>工作要求说明</div>
            <Input.TextArea
              rows={5}
              placeholder="说明这位 AI 成员重点关注什么、输出什么格式…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>
              指定模型（可选，留空使用团队默认模型）
            </div>
            <Input value={model} onChange={(e) => setModel(e.target.value)} />
          </div>
        </Space>
      </Modal>
    </Drawer>
  );
}

export interface TaskRolesModalProps {
  open: boolean;
  taskName: string;
  stage?: AiTeamPipelineStage;
  currentRoles: AiTeamPipelineRole[];
  availableRoles: AiTeamAvailableRole[];
  pausingTask?: boolean;
  resumingTask?: boolean;
  onPauseTask?: () => Promise<void>;
  onSaveRoles: (
    memberAgentIds: string[],
    options?: { resumeAfterSave?: boolean },
  ) => Promise<void>;
  onOpenRoleLibrary: () => void;
  onClose: () => void;
}

export function TaskRolesModal({
  open,
  taskName,
  stage,
  currentRoles,
  availableRoles,
  pausingTask = false,
  resumingTask = false,
  onPauseTask,
  onSaveRoles,
  onOpenRoleLibrary,
  onClose,
}: TaskRolesModalProps) {
  const isWorking =
    stage === "planning" || stage === "executing" || stage === "checking";
  const isPaused = stage === "paused";
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [savingMode, setSavingMode] = useState<null | "save" | "resume">(null);

  useEffect(() => {
    if (!open) return;
    setSelectedRoleIds(resolveInitialTaskRoleIds(currentRoles, availableRoles));
    setSavingMode(null);
  }, [open, currentRoles, availableRoles]);

  const roleMap = useMemo(
    () => buildTaskRoleMap(currentRoles, availableRoles),
    [availableRoles, currentRoles],
  );

  const selectableRoles = useMemo(
    () => buildSelectableTaskRoles(availableRoles, currentRoles),
    [availableRoles, currentRoles],
  );

  const toggleRole = (agentId: string) => {
    if (isWorking) return;
    setSelectedRoleIds((prev) => togglePipelineRoleId(prev, agentId, 1));
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    if (isWorking) return;
    setSelectedRoleIds((prev) => movePipelineRoleId(prev, idx, delta));
  };

  const handleSubmit = async (resumeAfterSave: boolean) => {
    if (isWorking || selectedRoleIds.length === 0 || savingMode) return;
    setSavingMode(resumeAfterSave ? "resume" : "save");
    try {
      await onSaveRoles(selectedRoleIds, { resumeAfterSave });
      onClose();
    } finally {
      setSavingMode(null);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={`调整 AI 分工 · ${taskName}`}
      width={560}
      footer={
        isWorking ? (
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
        ) : (
          <div className={styles.taskRolesFooter}>
            <button
              type="button"
              className={styles.linkInlineBtn}
              onClick={() => {
                onClose();
                onOpenRoleLibrary();
              }}
            >
              修改 AI 分工说明 →
            </button>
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
                    onClick={() => void handleSubmit(false)}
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
                    onClick={() => void handleSubmit(true)}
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
                  onClick={() => void handleSubmit(false)}
                >
                  {savingMode === "save" ? "保存中…" : "保存分工"}
                </button>
              )}
            </div>
          </div>
        )
      }
    >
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
                  onChange={() => toggleRole(r.agent_id)}
                >
                  {r.name}
                </Checkbox>
              );
            })}
          </div>
        </div>

        <div>
          <div className={styles.taskRolesSectionTitle}>
            执行顺序（已选 {selectedRoleIds.length} 位）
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
                  <div className={styles.taskRolesOrderBtns}>
                    <button
                      type="button"
                      className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                      aria-label={`上移 ${meta?.name || aid}`}
                      disabled={isWorking || idx === 0}
                      onClick={() => moveRole(idx, -1)}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className={`${styles.iconChipBtn} ${styles.iconSqBtn}`}
                      aria-label={`下移 ${meta?.name || aid}`}
                      disabled={isWorking || idx === selectedRoleIds.length - 1}
                      onClick={() => moveRole(idx, 1)}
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
    </Modal>
  );
}
