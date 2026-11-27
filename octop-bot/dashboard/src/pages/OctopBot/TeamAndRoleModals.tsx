import { useEffect, useState } from "react";
import {
  Alert,
  AutoComplete,
  Button,
  Checkbox,
  Drawer,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Switch,
  Tag,
} from "antd";
import { ArrowDown, ArrowUp, ChevronRight, Copy, Plus, Sparkles, Users } from "lucide-react";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamCitationContext,
  type AiTeamDeliverableVersion,
  type AiTeamExperience,
  type AiTeamLlmConfig,
  type AiTeamOverview,
  type AiTeamPublicMessage,
  type AiTeamTaskSummary,
  type AiTeamTeam,
} from "../../api/modules/octopBot";
import { invitesApi, localInviteUrl } from "../../api/modules/invites";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import { userGroupsApi } from "../../api/modules/userGroups";
import { useAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { isBotOnlyDesktop } from "../../utils/desktopBridge";
import { navAllowed, userCan } from "../../utils/permissions";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export type ToastFn = (
  text: string,
  tone?: "info" | "success" | "warn" | "error",
  action?: ToastAction,
) => void;

/* ── 1. Team Switcher / Creator / Member Invite Modal ────────────────────── */

export function TeamManagementModal({
  open,
  onClose,
  teams,
  activeTeamId,
  onSelectTeam,
  onChanged,
  toast,
}: {
  open: boolean;
  onClose: () => void;
  teams: AiTeamTeam[];
  activeTeamId?: string | null;
  onSelectTeam: (teamId: string | null) => void;
  onChanged: () => void;
  toast: ToastFn;
}) {
  const user = useCurrentUser();
  const canManageGroups = userCan(user, "user_groups");
  const canInvite = userCan(user, "users");
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [creating, setCreating] = useState(false);
  const [inviteTeamId, setInviteTeamId] = useState<string>(
    activeTeamId || teams[0]?.team_id || "",
  );
  const [inviteNote, setInviteNote] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [inviting, setInviting] = useState(false);

  useEffect(() => {
    if (activeTeamId) setInviteTeamId(activeTeamId);
    else if (teams[0]?.team_id) setInviteTeamId(teams[0].team_id);
  }, [activeTeamId, teams]);

  const handleCreateTeam = async () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      toast("请输入团队名称", "warn");
      return;
    }
    setCreating(true);
    try {
      const created = await userGroupsApi.create({
        name: trimmed,
        description: newDesc.trim() || null,
        enabled: true,
      });
      if (user?.id) {
        try {
          await userGroupsApi.replaceMembers(created.user_group_id, [user.id]);
        } catch {
          // Creator may already be auto-joined or member update optional
        }
      }
      setNewName("");
      setNewDesc("");
      toast(`已创建团队「${created.name}」`, "success");
      onSelectTeam(created.user_group_id);
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "创建团队失败", "error");
    } finally {
      setCreating(false);
    }
  };

  const handleCreateInvite = async () => {
    setInviting(true);
    try {
      const row = await invitesApi.create({
        note: inviteNote.trim() || "邀请加入智能组织团队",
        expires_in_days: 7,
        user_group_id: inviteTeamId || null,
      });
      const url = localInviteUrl(row.code);
      setInviteUrl(url);
      toast("已生成团队绑定邀请链接（注册后自动入组）", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "生成邀请链接失败", "error");
    } finally {
      setInviting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="团队切换、创建与成员邀请"
      width={560}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
            我所属的团队（切换后严格按团队隔离任务、公开对话与经验）
          </div>
          {teams.length === 0 ? (
            <Alert
              type="info"
              showIcon
              message="您尚未加入任何启用态团队，当前以个人独立工作区视角运行。"
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {teams.map((tm) => {
                const active = tm.team_id === activeTeamId;
                return (
                  <div
                    key={tm.team_id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "10px 12px",
                      borderRadius: 12,
                      border: active
                        ? "1px solid #2563eb"
                        : "1px solid var(--octop-border, #e5e7eb)",
                      background: active ? "rgba(37,99,235,0.06)" : "transparent",
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>
                        {tm.name}{" "}
                        <Tag style={{ marginLeft: 4 }}>
                          {tm.member_count} 人
                        </Tag>
                      </div>
                      {tm.description && (
                        <div style={{ fontSize: 12, opacity: 0.72 }}>
                          {tm.description}
                        </div>
                      )}
                    </div>
                    <Button
                      size="small"
                      type={active ? "primary" : "default"}
                      onClick={() => {
                        onSelectTeam(tm.team_id);
                        onClose();
                      }}
                    >
                      {active ? "当前团队" : "切换进入"}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {canManageGroups && (
          <div
            style={{
              padding: 12,
              borderRadius: 12,
              border: "1px solid var(--octop-border, #e5e7eb)",
            }}
          >
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                marginBottom: 8,
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Users size={15} /> 创建新团队（复用原生 user_groups）
            </div>
            <Space direction="vertical" style={{ width: "100%" }}>
              <Input
                placeholder="团队名称，如：产品研发交付组"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <Input
                placeholder="团队说明（可选）"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
              />
              <Button
                type="primary"
                icon={<Plus size={14} />}
                loading={creating}
                onClick={() => void handleCreateTeam()}
              >
                创建团队并切换
              </Button>
            </Space>
          </div>
        )}

        {canInvite && (
          <div
            style={{
              padding: 12,
              borderRadius: 12,
              border: "1px solid var(--octop-border, #e5e7eb)",
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
              生成团队专属邀请码（成员注册后自动入组）
            </div>
            <Space direction="vertical" style={{ width: "100%" }}>
              <Select
                style={{ width: "100%" }}
                placeholder="选择受邀成员自动加入的团队（可选）"
                allowClear
                value={inviteTeamId || undefined}
                onChange={(v) => setInviteTeamId(v || "")}
                options={teams.map((t) => ({
                  value: t.team_id,
                  label: `${t.name} (${t.member_count}人)`,
                }))}
              />
              <Input
                placeholder="邀请备注（可选）"
                value={inviteNote}
                onChange={(e) => setInviteNote(e.target.value)}
              />
              <Button
                loading={inviting}
                onClick={() => void handleCreateInvite()}
              >
                生成一次性邀请链接
              </Button>
              {inviteUrl && (
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <Input value={inviteUrl} readOnly />
                  <Button
                    icon={<Copy size={14} />}
                    onClick={() => {
                      void navigator.clipboard?.writeText(inviteUrl);
                      toast("邀请链接已复制", "success");
                    }}
                  >
                    复制
                  </Button>
                </div>
              )}
            </Space>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ── 2. Custom Roles & Default System Prompt Drawer ──────────────────────── */

export function RoleLibraryDrawer({
  open,
  onClose,
  roles,
  onCreateNativeBot,
  onCreateManagedBot,
  onChanged,
  toast,
}: {
  open: boolean;
  onClose: () => void;
  roles: AiTeamAvailableRole[];
  onCreateNativeBot: () => void;
  onCreateManagedBot: () => void;
  onChanged: () => void;
  toast: ToastFn;
}) {
  const user = useCurrentUser();
  const { refresh: refreshAgents } = useAgent();
  const standalone = isBotOnlyDesktop();
  const canCreate = standalone || navAllowed(user, "experts");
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
      await octopAgentsApi.updateRole(editing.agent_id, {
        name: name.trim() || editing.name,
        description: desc.trim() || null,
        system_prompt: prompt,
        default_model: model.trim() || null,
      });
      await refreshAgents({ silent: true, force: true });
      toast(`已更新角色「${name.trim() || editing.name}」及默认系统提示词`, "success");
      setEditing(null);
      onChanged();
    } catch (err) {
      toast(
        err instanceof Error
          ? err.message
          : "更新失败（仅角色所有者或管理员可编辑系统提示词）",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="自定义 AI 角色与默认系统提示词"
      width={540}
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
              新建自定义角色
            </Button>
            {!standalone && (
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  onCreateManagedBot();
                }}
              >
                + 托管 Agent
              </Button>
            )}
          </Space>
        ) : null
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Alert
          type="info"
          showIcon
          message="发起交付任务时可从下方自由编排 1~N 个自定义角色及执行顺序；私密 Bot 不会出现在共享任务角色库中。"
        />
        {roles.map((r) => (
          <div
            key={r.agent_id}
            style={{
              padding: "12px 14px",
              borderRadius: 12,
              border: "1px solid var(--octop-border, #e5e7eb)",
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
                <Sparkles size={15} color="#2563eb" />
                <strong style={{ fontSize: 14 }}>{r.name}</strong>
                {r.is_preset && <Tag color="blue">内置预设</Tag>}
                {r.is_shared && <Tag color="green">团队共享</Tag>}
              </div>
              <Button size="small" onClick={() => openEdit(r)}>
                编辑提示词
              </Button>
            </div>
            {r.description && (
              <div style={{ fontSize: 12.5, opacity: 0.78 }}>{r.description}</div>
            )}
            <div
              style={{
                fontSize: 12,
                padding: "6px 10px",
                borderRadius: 8,
                background: "rgba(15,23,42,0.04)",
                whiteSpace: "pre-wrap",
                maxHeight: 92,
                overflow: "auto",
              }}
            >
              {r.system_prompt?.trim()
                ? r.system_prompt
                : "（使用阶段默认系统提示词，点击「编辑提示词」自定义）"}
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={Boolean(editing)}
        onCancel={() => setEditing(null)}
        onOk={() => void handleSave()}
        confirmLoading={saving}
        title={`编辑角色 · ${editing?.name ?? ""}`}
        okText="保存角色与提示词"
      >
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>角色名称</div>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>角色职责简介</div>
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>
              默认系统提示词（System Prompt）
            </div>
            <Input.TextArea
              rows={6}
              placeholder="定义该角色的思考原则、输出结构、验收标准偏好等..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>
              默认模型标识（可选，留空跟随全局活跃模型）
            </div>
            <Input
              placeholder="例如 deepseek/deepseek-chat"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>
        </Space>
      </Modal>
    </Drawer>
  );
}

/* ── 3. New Task Modal (supports 1~N custom roles + ordering + file upload) ── */

export function NewTaskModal({
  open,
  onClose,
  availableRoles,
  activeTeamId,
  prefill,
  knownProjects = [],
  onCreated,
  toast,
}: {
  open: boolean;
  onClose: () => void;
  availableRoles: AiTeamAvailableRole[];
  activeTeamId?: string | null;
  prefill?: {
    name?: string;
    project_id?: string;
    goal?: string;
    input_content?: string;
    acceptance_criteria?: string;
  } | null;
  knownProjects?: string[];
  onCreated: (bundle: Awaited<ReturnType<typeof aiTeamApi.createTask>>) => void;
  toast: ToastFn;
}) {
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("default");
  const [goal, setGoal] = useState("");
  const [inputDocName, setInputDocName] = useState("任务输入资料.md");
  const [inputContent, setInputContent] = useState("");
  const [criteria, setCriteria] = useState("");
  const [budgetYuan, setBudgetYuan] = useState(25);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([
    "ai-planner",
    "ai-executor",
    "ai-checker",
  ]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(prefill?.name ?? "");
    setProjectId(prefill?.project_id ?? "default");
    setGoal(prefill?.goal ?? "");
    setInputContent(prefill?.input_content ?? "");
    setCriteria(prefill?.acceptance_criteria ?? "");
    setInputDocName("任务输入资料.md");
    setBudgetYuan(25);
    setAdvancedOpen(false);
    const defaultIds = ["ai-planner", "ai-executor", "ai-checker"].filter((id) =>
      availableRoles.some((r) => r.agent_id === id),
    );
    setSelectedRoleIds(
      defaultIds.length
        ? defaultIds
        : availableRoles.slice(0, 3).map((r) => r.agent_id),
    );
  }, [open, prefill, availableRoles]);

  const isDirty = Boolean(
    name.trim() !== (prefill?.name ?? "").trim() ||
      goal.trim() !== (prefill?.goal ?? "").trim() ||
      inputContent.trim() !== (prefill?.input_content ?? "").trim(),
  );

  const handleRequestClose = () => {
    if (!isDirty || submitting) {
      onClose();
      return;
    }
    Modal.confirm({
      title: "放弃未保存的新任务？",
      content: "当前填写的任务内容尚未发起，关闭后将不会保留。",
      okText: "放弃并关闭",
      cancelText: "继续编辑",
      okButtonProps: { danger: true },
      onOk: onClose,
    });
  };

  const toggleRole = (aid: string) => {
    setSelectedRoleIds((prev) =>
      prev.includes(aid) ? prev.filter((id) => id !== aid) : [...prev, aid],
    );
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    setSelectedRoleIds((prev) => {
      const next = [...prev];
      const target = idx + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setInputDocName(file.name);
    const reader = new FileReader();
    reader.onload = () => setInputContent(String(reader.result || ""));
    reader.readAsText(file);
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast("请填写任务名称", "warn");
      return;
    }
    if (selectedRoleIds.length === 0) {
      toast("请至少选择 1 个参与执行的 AI 角色", "warn");
      return;
    }
    setSubmitting(true);
    try {
      const res = await aiTeamApi.createTask({
        name: name.trim(),
        project_id: projectId.trim() || "default",
        goal: goal.trim(),
        input_doc_name: inputDocName,
        input_content: inputContent.trim(),
        acceptance_criteria: criteria.trim(),
        budget_limit_cents: Math.round((budgetYuan || 25) * 100),
        team_id: activeTeamId || undefined,
        member_agent_ids: selectedRoleIds,
        async_run: true,
      });
      toast(
        res.async_running
          ? `任务「${name.trim()}」已发起，正在后台执行角色协同...`
          : `任务「${name.trim()}」已发起`,
        "success",
      );
      onCreated(res);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "创建任务失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const roleMap = new Map(availableRoles.map((r) => [r.agent_id, r]));
  const projectOptions = Array.from(
    new Set(["default", ...knownProjects].filter(Boolean)),
  ).map((value) => ({ value }));

  return (
    <Modal
      open={open}
      onCancel={handleRequestClose}
      onOk={() => void handleSubmit()}
      confirmLoading={submitting}
      title="发起团队交付任务"
      okText="创建并启动角色协同"
      width={560}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>任务名称 *</div>
          <Input
            placeholder="如：客户 A 会员积分系统需求方案"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>
            任务目标（留空则自动进入「待补充」状态）
          </div>
          <Input.TextArea
            rows={2}
            placeholder="说明交付目标与受众..."
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </div>

        <div>
          <div
            style={{
              fontSize: 12,
              marginBottom: 4,
              display: "flex",
              justifyContent: "space-between",
            }}
          >
            <span>输入资料（{inputDocName}）</span>
            <label
              style={{
                color: "var(--fn-color-brand, #e85d75)",
                cursor: "pointer",
                fontWeight: 500,
              }}
            >
              📎 上传 .txt/.md/.csv/.json
              <input
                type="file"
                accept=".txt,.md,.csv,.json"
                style={{ display: "none" }}
                onChange={handleFile}
              />
            </label>
          </div>
          <Input.TextArea
            rows={3}
            placeholder="粘贴访谈纪要、业务规则或点击右上角上传文件..."
            value={inputContent}
            onChange={(e) => setInputContent(e.target.value)}
          />
        </div>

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
            onClick={() => setAdvancedOpen((v) => !v)}
            style={{
              width: "100%",
              padding: "9px 12px",
              border: "none",
              background: "transparent",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 12.5,
              fontWeight: 600,
              color: "var(--fn-text-secondary, #4b5563)",
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <ChevronRight
                size={14}
                style={{
                  transform: advancedOpen ? "rotate(90deg)" : "rotate(0deg)",
                  transition: "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              />
              高级选项（默认：{selectedRoleIds.length} 个协作角色 · 预算 ¥
              {budgetYuan} · 项目 {projectId || "default"}）
            </span>
            <span style={{ color: "var(--fn-color-brand, #e85d75)" }}>
              {advancedOpen ? "收起" : "展开"}
            </span>
          </button>

          <div
            style={{
              display: "grid",
              gridTemplateRows: advancedOpen ? "1fr" : "0fr",
              transition: "grid-template-rows 240ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            <div
              style={{
                overflow: "hidden",
                visibility: advancedOpen ? "visible" : "hidden",
              }}
            >
              <Space
                direction="vertical"
                style={{
                  width: "100%",
                  padding: "10px 12px 12px",
                  borderTop: "1px solid var(--fn-border-secondary, #f3f4f6)",
                }}
                size={12}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12, marginBottom: 4 }}>所属项目</div>
                    <AutoComplete
                      style={{ width: "100%" }}
                      options={projectOptions}
                      value={projectId}
                      onChange={setProjectId}
                      placeholder="输入或选择项目名称"
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12, marginBottom: 4 }}>
                      AI 预算上限（元）
                    </div>
                    <InputNumber
                      min={5}
                      max={1000}
                      value={budgetYuan}
                      onChange={(v) => setBudgetYuan(Number(v || 25))}
                      style={{ width: "100%" }}
                    />
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12, marginBottom: 4 }}>验收标准</div>
                  <Input
                    placeholder="如：可测试验收条件、正文 <= 10 页"
                    value={criteria}
                    onChange={(e) => setCriteria(e.target.value)}
                  />
                </div>

                <div>
                  <div
                    style={{
                      fontSize: 12,
                      marginBottom: 6,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <span>
                      参与 AI 角色及执行顺序（已选 {selectedRoleIds.length} 个）
                    </span>
                    <Button
                      type="link"
                      size="small"
                      onClick={() =>
                        setSelectedRoleIds([
                          "ai-planner",
                          "ai-executor",
                          "ai-checker",
                        ])
                      }
                    >
                      恢复三角色默认预设
                    </Button>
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
                        onChange={() => toggleRole(r.agent_id)}
                      >
                        {r.name}
                      </Checkbox>
                    ))}
                  </div>
                  {selectedRoleIds.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        padding: "8px 10px",
                        borderRadius: 10,
                        background: "var(--fn-color-brand-bg, rgba(232, 93, 117, 0.06))",
                      }}
                    >
                      {selectedRoleIds.map((aid, idx) => (
                        <Tag
                          key={aid}
                          color="blue"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            padding: "2px 8px",
                          }}
                        >
                          <span>
                            {idx + 1}. {roleMap.get(aid)?.name || aid}
                          </span>
                          <ArrowUp
                            size={12}
                            style={{ cursor: "pointer" }}
                            onClick={() => moveRole(idx, -1)}
                          />
                          <ArrowDown
                            size={12}
                            style={{ cursor: "pointer" }}
                            onClick={() => moveRole(idx, 1)}
                          />
                        </Tag>
                      ))}
                    </div>
                  )}
                </div>
              </Space>
            </div>
          </div>
        </div>
      </Space>
    </Modal>
  );
}

/* ── 4. Citation Provenance 540px Drawer ─────────────────────────────────── */

export function CitationProvenanceDrawer({
  msgPk,
  onClose,
  onEditRequirement,
}: {
  msgPk: number | null;
  onClose: () => void;
  onEditRequirement: (ctx: AiTeamCitationContext) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<AiTeamCitationContext | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!msgPk) {
      setData(null);
      setErr("");
      return;
    }
    let alive = true;
    setLoading(true);
    setErr("");
    void aiTeamApi
      .citationContext(msgPk)
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((e) => {
        if (alive) setErr(e instanceof Error ? e.message : "加载溯源上下文失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [msgPk]);

  return (
    <Drawer
      open={Boolean(msgPk)}
      onClose={onClose}
      width={540}
      title={
        data
          ? `引用原文溯源 · ${data.citation_code}（${data.owner_name}）`
          : "引用原文溯源"
      }
      footer={
        data ? (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            {data.observer_readonly ? (
              <span style={{ fontSize: 12.5, opacity: 0.78 }}>
                🔒 旁观只读边界：仅原会话所有者可编辑或修订此要求
              </span>
            ) : (
              <Button
                type="primary"
                onClick={() => onEditRequirement(data)}
              >
                {data.requirement ? "修订 / 撤回要求" : "✓ 确认为项目要求"}
              </Button>
            )}
            <Button onClick={onClose}>关闭</Button>
          </div>
        ) : null
      }
    >
      {loading && (
        <div style={{ padding: 12 }}>
          <Skeleton active paragraph={{ rows: 4 }} />
        </div>
      )}
      {err && <Alert type="error" message={err} />}
      {data && !loading && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: "var(--fn-color-brand-bg, rgba(232, 93, 117, 0.06))",
              fontSize: 13,
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "center",
            }}
          >
            <strong>{data.thread_title}</strong>
            <Tag color="blue">项目：{data.project_id}</Tag>
            <Tag>被 {data.referenced_task_count} 个任务引用</Tag>
            {data.requirement ? (
              <Tag
                color={
                  data.requirement.status === "active"
                    ? "green"
                    : data.requirement.status === "revoked"
                    ? "red"
                    : "orange"
                }
              >
                已确认项目要求 {data.requirement.req_id} v{data.requirement.version} ·{" "}
                {data.requirement.status === "active"
                  ? "生效中"
                  : data.requirement.status === "revoked"
                  ? "已撤回"
                  : "已修订"}
              </Tag>
            ) : (
              <Tag>团队公开对话</Tag>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {data.context_messages.map((m) => (
              <div
                key={m.msg_pk}
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  border: m.is_target
                    ? "1.5px solid var(--fn-color-brand, #e85d75)"
                    : "1px solid var(--fn-border-primary, #e5e7eb)",
                  background: m.is_target
                    ? "var(--fn-color-brand-bg, rgba(232, 93, 117, 0.06))"
                    : "transparent",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 12,
                    marginBottom: 4,
                  }}
                >
                  <span>
                    <strong>{m.speaker}</strong>{" "}
                    <Tag
                      color={m.is_ai_suggestion ? "default" : "blue"}
                      style={{ marginLeft: 4 }}
                    >
                      {m.badge}
                    </Tag>
                  </span>
                  <span style={{ opacity: 0.65 }}>
                    {m.citation_code} · {m.time_label}
                  </span>
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>
                  {m.text}
                </div>
              </div>
            ))}
          </div>

          {data.security_rules?.length > 0 && (
            <div
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                background: "rgba(15,23,42,0.03)",
                fontSize: 12,
              }}
            >
              <div style={{ fontWeight: 600, marginBottom: 4 }}>
                安全与联动规则
              </div>
              {data.security_rules.map((r, i) => (
                <div key={i}>• {r}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

/* ── 5. Confirm / Revise / Revoke Requirement Modal ──────────────────────── */

export function RequirementModal({
  target,
  onClose,
  onDone,
  toast,
}: {
  target: {
    mode: "confirm" | "edit";
    thread_id: string;
    msg_pk: number;
    project_id: string;
    req_id?: string;
    title: string;
    statement: string;
  } | null;
  onClose: () => void;
  onDone: () => void;
  toast: ToastFn;
}) {
  const [title, setTitle] = useState("");
  const [statement, setStatement] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setTitle(target.title);
    setStatement(target.statement);
  }, [target]);

  const handleSave = async (revoke = false) => {
    if (!target) return;
    setSaving(true);
    try {
      if (target.mode === "edit" && target.req_id) {
        const res = await aiTeamApi.updateRequirement(target.req_id, {
          statement: revoke ? undefined : statement.trim(),
          revoke,
        });
        toast(
          revoke
            ? `已撤回要求 ${res.req_id}，联动提醒 ${res.alerted_groups.length} 个在途任务`
            : `已修订要求 ${res.req_id} 至 v${res.version}，联动提醒 ${res.alerted_groups.length} 个在途任务`,
          "success",
        );
      } else {
        await aiTeamApi.confirmRequirement({
          thread_id: target.thread_id,
          msg_pk: target.msg_pk,
          title: title.trim() || "已确认项目要求",
          statement: statement.trim(),
          project_id: target.project_id || "customer-a",
        });
        toast("已升格为正式项目要求（所属会话自动置为团队公开）", "success");
      }
      onDone();
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(target)}
      onCancel={onClose}
      title={
        target?.mode === "edit"
          ? `修订 / 撤回项目要求 · ${target.req_id}`
          : "确认为正式项目要求"
      }
      footer={
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <div>
            {target?.mode === "edit" && (
              <Popconfirm
                title="确认撤回此项目要求？"
                description="撤回后将自动向同团队在途任务发送变更告警。"
                okText="确认撤回"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleSave(true)}
              >
                <Button danger loading={saving}>
                  撤回此要求
                </Button>
              </Popconfirm>
            )}
          </div>
          <Space>
            <Button onClick={onClose}>取消</Button>
            <Button
              type="primary"
              loading={saving}
              onClick={() => void handleSave(false)}
            >
              {target?.mode === "edit" ? "保存修订并联动提醒" : "确认升格"}
            </Button>
          </Space>
        </div>
      }
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        {target?.mode === "confirm" && (
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>要求标题</div>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
        )}
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>正式约束内容</div>
          <Input.TextArea
            rows={4}
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
          />
        </div>
      </Space>
    </Modal>
  );
}

/* ── 6. Reject Deliverable Modal ─────────────────────────────────────────── */

export function RejectDeliverableModal({
  open,
  version,
  revisionCount,
  maxRevisions,
  onClose,
  onConfirm,
}: {
  open: boolean;
  version: number;
  revisionCount: number;
  maxRevisions: number;
  onClose: () => void;
  onConfirm: (comment: string) => Promise<void>;
}) {
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setComment("");
  }, [open]);

  const submit = async () => {
    if (!comment.trim()) return;
    setSaving(true);
    try {
      await onConfirm(comment.trim());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      confirmLoading={saving}
      title={`退回 v${version} 并修订（已修订 ${revisionCount}/${maxRevisions} 轮）`}
      okText="提交退回意见"
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        <Alert
          type={revisionCount >= maxRevisions ? "warning" : "info"}
          showIcon
          message={
            revisionCount >= maxRevisions
              ? "本任务已达自动修订轮次上限，本次退回将触发熔断保护并交由人工接管。"
              : "退回后 AI 将自动生成新版本，旧版批准自动失效，并提炼一条 8 字段团队经验候选。"
          }
        />
        <Input.TextArea
          rows={4}
          placeholder="请输入具体修订意见，例如：请为每个功能模块补充可测试的验收条件与异常边界..."
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </Space>
    </Modal>
  );
}

/* ── 7. Experience Governance Edit/Publish Modal ─────────────────────────── */

export function ExperienceEditModal({
  exp,
  onClose,
  onSaved,
  toast,
}: {
  exp: AiTeamExperience | null;
  onClose: () => void;
  onSaved: () => void;
  toast: ToastFn;
}) {
  const [title, setTitle] = useState("");
  const [appWhen, setAppWhen] = useState("");
  const [notAppWhen, setNotAppWhen] = useState("");
  const [steps, setSteps] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!exp) return;
    setTitle(exp.title);
    setAppWhen(exp.applicable_when);
    setNotAppWhen(exp.not_applicable_when);
    setSteps(exp.action_steps);
  }, [exp]);

  const handlePublish = async () => {
    if (!exp) return;
    setSaving(true);
    try {
      const res = await aiTeamApi.publishExperience(exp.exp_id, {
        title: title.trim(),
        applicable_when: appWhen.trim(),
        not_applicable_when: notAppWhen.trim(),
        action_steps: steps.trim(),
      });
      toast(
        `经验 #${res.exp_id} v${res.version} 已审核发布，将自动参与后续同类任务匹配`,
        "success",
      );
      onSaved();
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "发布经验失败", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(exp)}
      onCancel={onClose}
      onOk={() => void handlePublish()}
      confirmLoading={saving}
      title={`审核 / 编辑团队经验 · #${exp?.exp_id ?? ""}`}
      okText={exp?.status === "published" ? "保存并递增版本" : "审核并发布生效"}
      width={580}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={10}>
        {exp?.source_revision_note && (
          <div style={{ fontSize: 12, opacity: 0.72 }}>
            {exp.source_revision_note}
          </div>
        )}
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>经验标题</div>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>适用条件</div>
          <Input value={appWhen} onChange={(e) => setAppWhen(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>不适用条件</div>
          <Input
            value={notAppWhen}
            onChange={(e) => setNotAppWhen(e.target.value)}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>执行步骤</div>
          <Input.TextArea
            rows={4}
            value={steps}
            onChange={(e) => setSteps(e.target.value)}
          />
        </div>
      </Space>
    </Modal>
  );
}

/* ── 8. Cite Picker Modal (+ 引用团队对话) ───────────────────────────────── */

export function CitePickerModal({
  open,
  publicThreads,
  onClose,
  onPick,
}: {
  open: boolean;
  publicThreads: AiTeamPublicMessage[];
  onClose: () => void;
  onPick: (msgPk: number) => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const filtered = publicThreads.filter((m) => {
    if (!q.trim()) return true;
    const kw = q.trim().toLowerCase();
    return (
      m.text.toLowerCase().includes(kw) ||
      m.owner_name.toLowerCase().includes(kw) ||
      m.citation_code.toLowerCase().includes(kw)
    );
  });

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="引用团队公开对话作为可溯源依据"
      width={580}
    >
      <Input.Search
        placeholder="搜索发言人、#M-编号或关键词..."
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{ marginBottom: 12 }}
      />
      <div
        style={{
          maxHeight: 380,
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        {filtered.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", opacity: 0.65 }}>
            暂无可引用的同团队公开对话
          </div>
        ) : (
          filtered.map((m) => (
            <div
              key={m.msg_pk}
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid var(--octop-border, #e5e7eb)",
                display: "flex",
                justifyContent: "space-between",
                gap: 10,
                alignItems: "center",
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12, marginBottom: 3 }}>
                  <strong>{m.owner_name}</strong> · {m.citation_code}{" "}
                  <Tag color={m.is_ai_suggestion ? "default" : "blue"}>
                    {m.authority_tag}
                  </Tag>
                </div>
                <div
                  style={{
                    fontSize: 13.5,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {m.text}
                </div>
              </div>
              <Button
                size="small"
                type="primary"
                onClick={() => {
                  void onPick(m.msg_pk).then(onClose);
                }}
              >
                引用
              </Button>
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}

/* ── 9. LLM Shortcut Config Modal (with direct test-before-save) ─────────── */

export function LlmConfigModal({
  open,
  config,
  onClose,
  onSaved,
  toast,
}: {
  open: boolean;
  config: AiTeamLlmConfig | null;
  onClose: () => void;
  onSaved: () => void;
  toast: ToastFn;
}) {
  const [providerName, setProviderName] = useState("DeepSeek / OpenAI 兼容");
  const [baseUrl, setBaseUrl] = useState("https://api.deepseek.com/v1");
  const [model, setModel] = useState("deepseek-chat");
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!open || !config) return;
    setProviderName(config.provider_name || "DeepSeek / OpenAI 兼容");
    setBaseUrl(config.base_url || "https://api.deepseek.com/v1");
    setModel(config.model || "deepseek-chat");
    setApiKey("");
    setEnabled(config.enabled);
    setTestResult(null);
  }, [open, config]);

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await aiTeamApi.testLlmConfig({
        provider_name: providerName,
        base_url: baseUrl,
        model,
        api_key: apiKey.trim() || undefined,
        enabled,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "测试失败",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await aiTeamApi.saveLlmConfig({
        provider_name: providerName,
        base_url: baseUrl,
        model,
        api_key: apiKey.trim() || undefined,
        enabled,
      });
      toast("LLM 快捷配置已保存", "success");
      onSaved();
      onClose();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "保存失败（需要管理员权限）",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="模型与 LLM 快捷配置（优先复用原生供应商，未配置自动降级）"
      footer={
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <Button loading={testing} onClick={() => void handleTest()}>
            测试连通性
          </Button>
          <Space>
            <Button onClick={onClose}>取消</Button>
            <Button
              type="primary"
              loading={saving}
              onClick={() => void handleSave()}
            >
              保存配置
            </Button>
          </Space>
        </div>
      }
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>供应商名称</div>
          <Input
            value={providerName}
            onChange={(e) => setProviderName(e.target.value)}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>Base URL</div>
          <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>模型名</div>
          <Input value={model} onChange={(e) => setModel(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>
            API Key（{config?.has_api_key ? `已存 ${config.api_key_masked}，留空保持不变` : "未配置"}）
          </div>
          <Input.Password
            placeholder="sk-..."
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Switch checked={enabled} onChange={setEnabled} />
          <span style={{ fontSize: 13 }}>启用真实模型调用</span>
        </div>
        {testResult && (
          <Alert
            type={testResult.ok ? "success" : "error"}
            showIcon
            message={testResult.message}
          />
        )}
      </Space>
    </Modal>
  );
}

/* ── 10. Task Group Settings Modal (name, budget, maxRevisions, custom roles) ── */

export function TaskSettingsModal({
  open,
  task,
  availableRoles,
  isOwner = false,
  onClose,
  onSaved,
  onArchiveToggle,
  toast,
}: {
  open: boolean;
  task: AiTeamTaskSummary | null;
  availableRoles: AiTeamAvailableRole[];
  isOwner?: boolean;
  onClose: () => void;
  onSaved: (bundle: AiTeamOverview) => void;
  onArchiveToggle?: (archived: boolean) => Promise<void>;
  toast: ToastFn;
}) {
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [budgetYuan, setBudgetYuan] = useState(25);
  const [maxRevisions, setMaxRevisions] = useState(2);
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState(false);

  useEffect(() => {
    if (!open || !task) return;
    setName(task.name);
    setProjectId(task.project_id || "customer-a");
    setBudgetYuan(Math.max(5, Math.round((task.budget_limit_cents || 2500) / 100)));
    setMaxRevisions(task.max_revisions || 2);
    setRoleIds(
      task.pipeline_roles?.length
        ? task.pipeline_roles.map((r) => r.agent_id)
        : ["ai-planner", "ai-executor", "ai-checker"],
    );
  }, [open, task]);

  const roleMap = new Map(availableRoles.map((r) => [r.agent_id, r]));

  const toggleRole = (aid: string) => {
    setRoleIds((prev) =>
      prev.includes(aid) ? prev.filter((id) => id !== aid) : [...prev, aid],
    );
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    setRoleIds((prev) => {
      const next = [...prev];
      const target = idx + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleSave = async () => {
    if (!task) return;
    if (!name.trim() || roleIds.length === 0) {
      toast("请填写任务名称并至少保留 1 个参与角色", "warn");
      return;
    }
    setSaving(true);
    try {
      const res = await aiTeamApi.updateTaskSettings(task.group_id, {
        name: name.trim(),
        project_id: projectId.trim() || "customer-a",
        budget_limit_cents: Math.round((budgetYuan || 25) * 100),
        max_revisions: maxRevisions || 2,
        member_agent_ids: roleIds,
      });
      toast("任务设置与参与角色已保存", "success");
      onSaved(res);
      onClose();
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "仅任务负责人可更新任务设置",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(task)}
      onCancel={onClose}
      onOk={() => void handleSave()}
      confirmLoading={saving}
      title="任务设置与自定义角色编排"
      okText="保存设置"
      width={560}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>任务名称</div>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>项目 ID</div>
            <Input
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            />
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>AI 预算上限（元）</div>
            <InputNumber
              min={5}
              max={1000}
              value={budgetYuan}
              onChange={(v) => setBudgetYuan(Number(v || 25))}
              style={{ width: "100%" }}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>最大自动修订轮次</div>
            <InputNumber
              min={1}
              max={10}
              value={maxRevisions}
              onChange={(v) => setMaxRevisions(Number(v || 2))}
              style={{ width: "100%" }}
            />
          </div>
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 6 }}>
            参与角色及流水线顺序（{roleIds.length} 个）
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
                checked={roleIds.includes(r.agent_id)}
                onChange={() => toggleRole(r.agent_id)}
              >
                {r.name}
              </Checkbox>
            ))}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {roleIds.map((aid, idx) => (
              <Tag
                key={aid}
                color="blue"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <span>
                  {idx + 1}. {roleMap.get(aid)?.name || aid}
                </span>
                <ArrowUp
                  size={12}
                  style={{ cursor: "pointer" }}
                  onClick={() => moveRole(idx, -1)}
                />
                <ArrowDown
                  size={12}
                  style={{ cursor: "pointer" }}
                  onClick={() => moveRole(idx, 1)}
                />
              </Tag>
            ))}
          </div>
        </div>
        {isOwner && task && onArchiveToggle && (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "10px 12px",
              borderRadius: 10,
              background: "var(--fn-bg-danger-light, rgba(239, 68, 68, 0.06))",
              border: "1px solid var(--fn-color-danger-border, rgba(239, 68, 68, 0.22))",
            }}
          >
            <div style={{ fontSize: 12.5 }}>
              <strong>{task.archived_at ? "任务已归档" : "归档任务"}</strong>
              <div style={{ opacity: 0.72 }}>
                {task.archived_at
                  ? "取消归档后任务将重新显示在默认看板中。"
                  : "软归档隐藏任务，完整保留历史交付物、审计轨迹与团队经验溯源。"}
              </div>
            </div>
            <Popconfirm
              title={
                task.archived_at
                  ? "确认取消归档该任务？"
                  : "确认归档该任务？（保留所有审计与经验记录）"
              }
              okText="确认"
              cancelText="取消"
              onConfirm={() => {
                setArchiving(true);
                void onArchiveToggle(!task.archived_at)
                  .then(() => onClose())
                  .finally(() => setArchiving(false));
              }}
            >
              <Button size="small" danger={!task.archived_at} loading={archiving}>
                {task.archived_at ? "取消归档" : "归档任务"}
              </Button>
            </Popconfirm>
          </div>
        )}
      </Space>
    </Modal>
  );
}

/* ── 11. Manual Deliverable Edit / Submit Modal (halted takeover) ────────── */

export function ManualDeliverableModal({
  open,
  task,
  latestVersion,
  onClose,
  onSubmitted,
  toast,
}: {
  open: boolean;
  task: AiTeamTaskSummary | null;
  latestVersion: AiTeamDeliverableVersion | null;
  onClose: () => void;
  onSubmitted: (newVersion: number) => Promise<void>;
  toast: ToastFn;
}) {
  const [title, setTitle] = useState("");
  const [contentMd, setContentMd] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !task) return;
    setTitle(latestVersion?.title || task.name);
    setContentMd(
      latestVersion?.content_md ||
        `# ${task.name}\n\n## 1. 交付正文\n请补充正式交付内容。\n\n## 2. 验收标准\n- 请填写可测试的验收条件。`,
    );
  }, [open, task, latestVersion]);

  const handleSubmit = async () => {
    if (!task) return;
    if (!title.trim() || !contentMd.trim()) {
      toast("请填写交付物标题和 Markdown 正文", "warn");
      return;
    }
    setSubmitting(true);
    try {
      const res = await aiTeamApi.createDeliverable(task.group_id, {
        title: title.trim(),
        content_md: contentMd,
        page_summary: `人工接管编辑 · ${contentMd.trim().length} 字`,
        input_doc_name: latestVersion?.input_doc_name || "人工修订稿.md",
      });
      toast(`已提交人工修订版 v${res.version}，进入「待测试」`, "success");
      await onSubmitted(res.version);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "提交交付物失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const initialContent =
    latestVersion?.content_md ||
    (task
      ? `# ${task.name}\n\n## 1. 交付正文\n请补充正式交付内容。\n\n## 2. 验收标准\n- 请填写可测试的验收条件。`
      : "");

  const handleRequestClose = () => {
    if (contentMd === initialContent || submitting) {
      onClose();
      return;
    }
    Modal.confirm({
      title: "放弃未提交的修改？",
      content: "当前编辑的交付物正文尚未提交，关闭后将丢失。",
      okText: "放弃并关闭",
      cancelText: "继续编辑",
      okButtonProps: { danger: true },
      onOk: onClose,
    });
  };

  return (
    <Modal
      open={open && Boolean(task)}
      onCancel={handleRequestClose}
      onOk={() => void handleSubmit()}
      confirmLoading={submitting}
      title="人工接管 · 编辑并提交新版交付物"
      okText="提交新版交付物（进入待测试）"
      width={680}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Alert
          type="info"
          showIcon
          message="手动提交新版本后，旧版本批准将自动失效，任务将从「已熔断」恢复为「待测试」供负责人验收。"
        />
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>交付物标题</div>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>Markdown 正文</div>
          <Input.TextArea
            rows={12}
            value={contentMd}
            onChange={(e) => setContentMd(e.target.value)}
            style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
          />
        </div>
      </Space>
    </Modal>
  );
}
