import { useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Input,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Tag,
} from "antd";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Copy,
  Paperclip,
  Pause,
  Play,
  Plus,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamCitationContext,
  type AiTeamCodeSource,
  type AiTeamDeliverableVersion,
  type AiTeamExecutionPlan,
  type AiTeamExperience,
  type AiTeamPipelineRole,
  type AiTeamPipelineStage,
  type AiTeamRequirement,
  type AiTeamTaskSummary,
  type AiTeamTeam,
  type AiTeamUser,
} from "../../api/modules/octopBot";
import { invitesApi, localInviteUrl } from "../../api/modules/invites";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import { userGroupsApi } from "../../api/modules/userGroups";
import { usersApi } from "../../api/modules/users";
import { useAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { navAllowed, userCan } from "../../utils/permissions";
import { extractTaskTitle, STARTER_EXAMPLES } from "./aiTeamUtils";
import {
  CodeSourcePicker,
  looksLikeCodeTask,
  type CodeSourceSelection,
} from "./aiTeam/CodeSourcePicker";
import codePickerStyles from "./aiTeam/CodeSourcePicker.module.less";
import { HumanAvatar } from "./aiTeam/TaskBoardView";
import styles from "./AiTeamWorkspace.module.less";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export type ToastFn = (
  text: string,
  tone?: "info" | "success" | "warn" | "error",
  action?: ToastAction,
) => void;

/* ── 1. Team Switcher, Human Member Duties & Invite Modal ────────────────── */

export function TeamManagementModal({
  open,
  onClose,
  teams,
  members = [],
  activeTeamId,
  onSelectTeam,
  onChanged,
  toast,
}: {
  open: boolean;
  onClose: () => void;
  teams: AiTeamTeam[];
  members?: AiTeamUser[];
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
  const [dutyDrafts, setDutyDrafts] = useState<
    Record<number, { roleTitle: string; responsibility: string }>
  >({});
  const [savingDuties, setSavingDuties] = useState(false);
  const [allUsers, setAllUsers] = useState<
    Array<{
      id: number;
      username: string;
      display_name?: string | null;
      disabled?: boolean;
    }>
  >([]);
  const [selectedAddUserId, setSelectedAddUserId] = useState<
    number | undefined
  >(undefined);
  const [addingMember, setAddingMember] = useState(false);
  const [removingUserId, setRemovingUserId] = useState<number | null>(null);
  const [showCreateUserForm, setShowCreateUserForm] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [creatingUser, setCreatingUser] = useState(false);

  const currentTeamId = activeTeamId || teams[0]?.team_id || "";

  useEffect(() => {
    if (!open || !canInvite || !canManageGroups) return;
    let cancelled = false;
    usersApi
      .list<{
        id: number;
        username: string;
        display_name?: string | null;
        disabled?: boolean;
      }>()
      .then((rows) => {
        if (!cancelled) setAllUsers(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (!cancelled) setAllUsers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, canInvite, canManageGroups]);

  useEffect(() => {
    if (activeTeamId) setInviteTeamId(activeTeamId);
    else if (teams[0]?.team_id) setInviteTeamId(teams[0].team_id);
  }, [activeTeamId, teams]);

  useEffect(() => {
    if (!open) return;
    const next: Record<number, { roleTitle: string; responsibility: string }> =
      {};
    for (const m of members) {
      next[m.id] = {
        roleTitle: m.role_title || m.job_title || "",
        responsibility: m.responsibility || "",
      };
    }
    setDutyDrafts(next);
  }, [open, members]);

  const handleSaveDuties = async () => {
    const tid = activeTeamId || teams[0]?.team_id;
    if (!tid) return;
    setSavingDuties(true);
    try {
      for (const m of members) {
        const d = dutyDrafts[m.id];
        if (!d) continue;
        if (
          d.roleTitle !== (m.role_title || m.job_title || "") ||
          d.responsibility !== (m.responsibility || "")
        ) {
          await aiTeamApi.updateMemberDuty(tid, m.id, {
            role_title: d.roleTitle.trim(),
            responsibility: d.responsibility.trim(),
          });
        }
      }
      toast("成员岗位分工已保存，AI 会按最新职责自动拉对人确认", "success");
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存成员职责失败", "error");
    } finally {
      setSavingDuties(false);
    }
  };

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
          // ignore if auto-joined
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
        note: inviteNote.trim() || "邀请加入协作团队",
        expires_in_days: 7,
        user_group_id: inviteTeamId || null,
      });
      const url = localInviteUrl(row.code);
      setInviteUrl(url);
      toast("已生成团队邀请链接（注册后自动入组）", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "生成邀请链接失败", "error");
    } finally {
      setInviting(false);
    }
  };

  const handleAddExistingMember = async () => {
    if (!currentTeamId || !selectedAddUserId) return;
    setAddingMember(true);
    try {
      const existing = await userGroupsApi.members(currentTeamId);
      const nextIds = Array.from(
        new Set([...(existing.user_ids || []), selectedAddUserId]),
      );
      await userGroupsApi.replaceMembers(currentTeamId, nextIds);
      setSelectedAddUserId(undefined);
      toast("已将成员加入当前团队", "success");
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "添加成员失败", "error");
    } finally {
      setAddingMember(false);
    }
  };

  const handleCreateAndAddMember = async () => {
    if (!currentTeamId) return;
    const uname = newUsername.trim();
    if (!uname) {
      toast("请输入用户名", "warn");
      return;
    }
    if (!newPassword) {
      toast("请输入初始密码（至少8位，含字母和数字）", "warn");
      return;
    }
    setCreatingUser(true);
    try {
      const created = await usersApi.create<{
        id: number;
        username: string;
        display_name?: string | null;
      }>({
        username: uname,
        display_name: newDisplayName.trim() || null,
        password: newPassword,
        role: "user",
      });
      const existing = await userGroupsApi.members(currentTeamId);
      const nextIds = Array.from(
        new Set([...(existing.user_ids || []), created.id]),
      );
      await userGroupsApi.replaceMembers(currentTeamId, nextIds);
      setAllUsers((prev) => [
        ...prev,
        {
          id: created.id,
          username: created.username,
          display_name: created.display_name,
        },
      ]);
      setNewUsername("");
      setNewDisplayName("");
      setNewPassword("");
      setShowCreateUserForm(false);
      toast(
        `已创建账号「${
          created.display_name || created.username
        }」并加入当前团队`,
        "success",
      );
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "创建账号失败", "error");
    } finally {
      setCreatingUser(false);
    }
  };

  const handleRemoveMember = async (memberId: number, label: string) => {
    if (!currentTeamId) return;
    setRemovingUserId(memberId);
    try {
      const existing = await userGroupsApi.members(currentTeamId);
      const nextIds = (existing.user_ids || []).filter((id) => id !== memberId);
      await userGroupsApi.replaceMembers(currentTeamId, nextIds);
      toast(`已将「${label}」移出当前团队`, "success");
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "移出成员失败", "error");
    } finally {
      setRemovingUserId(null);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="团队设置 · 成员职责与邀请"
      width={620}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
            当前所属团队（不同团队的任务与要求彼此独立）
          </div>
          {teams.length === 0 ? (
            <Alert
              type="info"
              showIcon
              message="您暂未加入团队，当前处于个人工作区。"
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
                        ? "1px solid var(--fn-color-brand, #4f46e5)"
                        : "1px solid var(--fn-border-primary, #e5e7eb)",
                      background: active
                        ? "var(--fn-color-brand-bg, rgba(79, 70, 229, 0.07))"
                        : "transparent",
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

        {(members.length > 0 || (canManageGroups && canInvite)) &&
          currentTeamId && (
            <div
              style={{
                padding: 12,
                borderRadius: 12,
                border: "1px solid var(--fn-border-primary, #e5e7eb)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 8,
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  真人成员职责分工（AI 据此自动拉对人一起确认）
                </span>
                {members.length > 0 && (
                  <Button
                    size="small"
                    type="primary"
                    loading={savingDuties}
                    onClick={() => void handleSaveDuties()}
                  >
                    保存分工
                  </Button>
                )}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {members.map((mb) => {
                  const draft = dutyDrafts[mb.id] || {
                    roleTitle: mb.role_title || mb.job_title || "",
                    responsibility: mb.responsibility || "",
                  };
                  const displayLabel = mb.display_name || mb.username;
                  return (
                    <div
                      key={mb.id}
                      style={{
                        display: "grid",
                        gridTemplateColumns:
                          canManageGroups && mb.id !== user?.id
                            ? "150px 1fr auto"
                            : "150px 1fr",
                        gap: 8,
                        padding: 8,
                        borderRadius: 10,
                        background: "var(--fn-bg-secondary, #f7f8fa)",
                        alignItems: "center",
                      }}
                    >
                      <Input
                        size="small"
                        addonBefore={displayLabel}
                        placeholder="岗位头衔"
                        value={draft.roleTitle}
                        onChange={(e) =>
                          setDutyDrafts((prev) => ({
                            ...prev,
                            [mb.id]: { ...draft, roleTitle: e.target.value },
                          }))
                        }
                      />
                      <Input
                        size="small"
                        placeholder="负责范围，如：负责接口说明、数据账本与高并发处理"
                        value={draft.responsibility}
                        onChange={(e) =>
                          setDutyDrafts((prev) => ({
                            ...prev,
                            [mb.id]: {
                              ...draft,
                              responsibility: e.target.value,
                            },
                          }))
                        }
                      />
                      {canManageGroups && mb.id !== user?.id && (
                        <Popconfirm
                          title={`确定将「${displayLabel}」移出当前团队？`}
                          okText="移出"
                          cancelText="取消"
                          onConfirm={() =>
                            void handleRemoveMember(mb.id, displayLabel)
                          }
                        >
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<Trash2 size={13} />}
                            loading={removingUserId === mb.id}
                            title="移出当前团队"
                          />
                        </Popconfirm>
                      )}
                    </div>
                  );
                })}
              </div>

              {canManageGroups && canInvite && (
                <div
                  style={{
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: "1px dashed var(--fn-border-primary, #e5e7eb)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{ display: "flex", gap: 8, alignItems: "center" }}
                  >
                    <Select
                      size="small"
                      showSearch
                      allowClear
                      style={{ flex: 1 }}
                      placeholder="选择已有账号手动加入当前团队"
                      optionFilterProp="label"
                      value={selectedAddUserId}
                      onChange={(v) => setSelectedAddUserId(v)}
                      options={allUsers
                        .filter(
                          (u) =>
                            !u.disabled && !members.some((m) => m.id === u.id),
                        )
                        .map((u) => ({
                          value: u.id,
                          label: u.display_name
                            ? `${u.display_name} (${u.username})`
                            : u.username,
                        }))}
                    />
                    <Button
                      size="small"
                      icon={<UserPlus size={13} />}
                      disabled={!selectedAddUserId}
                      loading={addingMember}
                      onClick={() => void handleAddExistingMember()}
                    >
                      加入团队
                    </Button>
                    <Button
                      size="small"
                      type="link"
                      onClick={() => setShowCreateUserForm((v) => !v)}
                    >
                      {showCreateUserForm ? "收起新建" : "+ 新建账号"}
                    </Button>
                  </div>

                  {showCreateUserForm && (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr 1fr auto",
                        gap: 6,
                        padding: 8,
                        borderRadius: 8,
                        background: "var(--fn-bg-secondary, #f7f8fa)",
                        alignItems: "center",
                      }}
                    >
                      <Input
                        size="small"
                        placeholder="用户名（必填）"
                        value={newUsername}
                        onChange={(e) => setNewUsername(e.target.value)}
                      />
                      <Input
                        size="small"
                        placeholder="姓名/显示名（可选）"
                        value={newDisplayName}
                        onChange={(e) => setNewDisplayName(e.target.value)}
                      />
                      <Input.Password
                        size="small"
                        placeholder="初始密码（≥8位含字母数字）"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                      />
                      <Button
                        size="small"
                        type="primary"
                        loading={creatingUser}
                        onClick={() => void handleCreateAndAddMember()}
                      >
                        创建并加入
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        {canManageGroups && (
          <div
            style={{
              padding: 12,
              borderRadius: 12,
              border: "1px solid var(--fn-border-primary, #e5e7eb)",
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
              <Users size={15} /> 创建新团队
            </div>
            <Space direction="vertical" style={{ width: "100%" }}>
              <Input
                placeholder="团队名称，如：产品研发团队"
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
              border: "1px solid var(--fn-border-primary, #e5e7eb)",
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
              生成团队邀请链接（同事注册后自动加入）
            </div>
            <Space direction="vertical" style={{ width: "100%" }}>
              <Select
                style={{ width: "100%" }}
                placeholder="选择受邀同事自动加入的团队"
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
                生成邀请链接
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

/* ── 2. AI Roles & Prompt Drawer ─────────────────────────────────────────── */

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
}: {
  open: boolean;
  onClose: () => void;
  roles: AiTeamAvailableRole[];
  activeTeamId?: string | null;
  hasRunningTask?: boolean;
  onCreateNativeBot: () => void;
  onCreateManagedBot: () => void;
  onChanged: () => void;
  toast: ToastFn;
}) {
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

/* ── 2b. Per-Task AI Role Pipeline Modal ────────────────────────────────── */

function roleSlotLabel(idx: number, total: number): string {
  if (total <= 1) return "执行起草";
  if (idx === 0) return "规划拆解";
  if (total >= 3 && idx === total - 1) return "核对把关";
  return "执行起草";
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
}: {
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
}) {
  const isWorking =
    stage === "planning" || stage === "executing" || stage === "checking";
  const isPaused = stage === "paused";
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [savingMode, setSavingMode] = useState<null | "save" | "resume">(null);

  useEffect(() => {
    if (!open) return;
    const initialIds = currentRoles.map((r) => r.agent_id).filter(Boolean);
    setSelectedRoleIds(
      initialIds.length > 0
        ? initialIds
        : availableRoles.slice(0, 3).map((r) => r.agent_id),
    );
    setSavingMode(null);
  }, [open, currentRoles, availableRoles]);

  const roleMap = useMemo(() => {
    const map = new Map<string, { name: string; description?: string }>();
    for (const r of currentRoles) {
      map.set(r.agent_id, { name: r.name });
    }
    for (const r of availableRoles) {
      map.set(r.agent_id, { name: r.name, description: r.description });
    }
    return map;
  }, [availableRoles, currentRoles]);

  const selectableRoles = useMemo(() => {
    const seen = new Set<string>();
    const list: { agent_id: string; name: string; description?: string }[] = [];
    for (const r of availableRoles) {
      if (seen.has(r.agent_id)) continue;
      seen.add(r.agent_id);
      list.push({
        agent_id: r.agent_id,
        name: r.name,
        description: r.description,
      });
    }
    for (const r of currentRoles) {
      if (seen.has(r.agent_id)) continue;
      seen.add(r.agent_id);
      list.push({ agent_id: r.agent_id, name: r.name });
    }
    return list;
  }, [availableRoles, currentRoles]);

  const toggleRole = (agentId: string) => {
    if (isWorking) return;
    setSelectedRoleIds((prev) => {
      if (prev.includes(agentId)) {
        if (prev.length <= 1) return prev;
        return prev.filter((id) => id !== agentId);
      }
      return [...prev, agentId];
    });
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    if (isWorking) return;
    setSelectedRoleIds((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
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
              <span>
                AI 正在执行中，请先暂停再调整分工（已有版本不丢失）
              </span>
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

/* ── 3. New Task Modal ("把一件事交给 AI 团队" — zero budget knobs) ─────── */

export const TASK_FILE_ACCEPT =
  ".pdf,.doc,.docx,.wps,.xls,.xlsx,.xlsm,.pptx,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.yaml,.yml,.html,.htm,.xml,.rst,.log";

const DIRECT_UTF8_TEXT_EXTS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".xml",
  ".rst",
  ".log",
]);

const MAX_TASK_INPUT_CHARS = 50000;
const MAX_TASK_ATTACH_COUNT = 8;
const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024;
const MAX_DIRECT_TEXT_BYTES = 256 * 1024;

interface TaskUploadedDoc {
  id: string;
  name: string;
  content: string;
  truncated?: boolean;
}

function fileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

function readBlobArrayBufferCompat(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

function decodeBoundedUtf8(buf: ArrayBuffer, clipped: boolean): string {
  const bytes = new Uint8Array(buf);
  if (!clipped) {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  for (let trim = 0; trim < 4 && trim <= bytes.length; trim++) {
    try {
      const view = trim === 0 ? bytes : bytes.subarray(0, bytes.length - trim);
      return new TextDecoder("utf-8", { fatal: true }).decode(view);
    } catch {
      // trim trailing incomplete UTF-8 byte
    }
  }
  throw new TypeError("Invalid UTF-8 byte sequence");
}

export async function parseUploadedTaskFile(
  file: File,
  t: TFunction,
): Promise<{
  name: string;
  content: string;
  truncated?: boolean;
}> {
  if (file.size > MAX_UPLOAD_FILE_BYTES) {
    throw new Error(
      t("aiTeamModal.fileTooLarge", {
        name: file.name,
        maxMb: 20,
        defaultValue: `文件「${file.name}」超过 20MB 大小上限，请精简后再上传`,
      }),
    );
  }
  const ext = fileExt(file.name);
  if (DIRECT_UTF8_TEXT_EXTS.has(ext)) {
    const emptyMsg = t("aiTeamModal.fileEmpty", {
      name: file.name,
      defaultValue: `文件「${file.name}」内容为空`,
    });
    if (file.size === 0) {
      throw new Error(emptyMsg);
    }
    const byteClipped = file.size > MAX_DIRECT_TEXT_BYTES;
    const slice = byteClipped ? file.slice(0, MAX_DIRECT_TEXT_BYTES) : file;
    let decodedUtf8: string | null = null;
    try {
      const buf = await readBlobArrayBufferCompat(slice);
      decodedUtf8 = decodeBoundedUtf8(buf, byteClipped);
    } catch {
      decodedUtf8 = null;
    }
    if (decodedUtf8 !== null) {
      const raw = decodedUtf8
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .trim();
      if (!raw) {
        throw new Error(emptyMsg);
      }
      const truncated = byteClipped || raw.length > MAX_TASK_INPUT_CHARS;
      return {
        name: file.name,
        content:
          raw.length > MAX_TASK_INPUT_CHARS
            ? raw.slice(0, MAX_TASK_INPUT_CHARS)
            : raw,
        truncated,
      };
    }
  }
  const parsed = await aiTeamApi.parseTaskFile(file);
  return {
    name: parsed.name || file.name,
    content: parsed.content,
    truncated: parsed.truncated,
  };
}

export function NewTaskModal({
  open,
  onClose,
  currentUserId,
  users = [],
  availableRoles,
  codeSources,
  onCodeSourcesChanged,
  activeTeamId,
  prefill,
  onCreated,
  toast,
}: {
  open: boolean;
  onClose: () => void;
  currentUserId?: number;
  users?: AiTeamUser[];
  availableRoles: AiTeamAvailableRole[];
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  activeTeamId?: string | null;
  prefill?: {
    name?: string;
    goal?: string;
    input_content?: string;
  } | null;
  onCreated: (bundle: Awaited<ReturnType<typeof aiTeamApi.createTask>>) => void;
  toast: ToastFn;
}) {
  const { t } = useTranslation();
  const [promptText, setPromptText] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [attachFiles, setAttachFiles] = useState<TaskUploadedDoc[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [approverId, setApproverId] = useState<number>(currentUserId || 0);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([
    "ai-planner",
    "ai-executor",
    "ai-checker",
  ]);
  const [codeSelection, setCodeSelection] =
    useState<CodeSourceSelection | null>(null);
  const [codeHintDismissed, setCodeHintDismissed] = useState(false);
  const [codePickerOpenSignal, setCodePickerOpenSignal] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const draftEpochRef = useRef(0);
  const uploadingFiles = uploadingCount > 0;

  useEffect(() => {
    draftEpochRef.current += 1;
    if (!open) {
      setUploadingCount(0);
      setDragActive(false);
      return;
    }
    setPromptText(prefill?.goal || prefill?.input_content || "");
    setCustomTitle(prefill?.name || "");
    setAttachFiles([]);
    setUploadingCount(0);
    setDragActive(false);
    setApproverId(currentUserId || users[0]?.id || 0);
    setCodeSelection(null);
    setCodeHintDismissed(false);
    setCodePickerOpenSignal(0);
    setAdvancedOpen(false);
    const defaultIds = ["ai-planner", "ai-executor", "ai-checker"].filter(
      (id) => availableRoles.some((r) => r.agent_id === id),
    );
    setSelectedRoleIds(
      defaultIds.length
        ? defaultIds
        : availableRoles.slice(0, 3).map((r) => r.agent_id),
    );
  }, [open, prefill, currentUserId, users, availableRoles]);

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

  const combinedAttachmentText = useMemo(() => {
    if (attachFiles.length === 0) return "";
    if (attachFiles.length === 1) return attachFiles[0].content;
    const headerLabel = t("aiTeamModal.attachmentHeading", "附件");
    return attachFiles
      .map((f) => `### ${headerLabel}：${f.name}\n${f.content}`)
      .join("\n\n");
  }, [attachFiles, t]);

  const overCharLimit = combinedAttachmentText.length > MAX_TASK_INPUT_CHARS;

  const ingestFiles = async (incoming: File[]) => {
    if (!incoming.length || uploadingFiles) return;
    const epoch = draftEpochRef.current;
    const slotsLeft = MAX_TASK_ATTACH_COUNT - attachFiles.length;
    if (slotsLeft <= 0) {
      toast(
        t("aiTeamModal.maxFilesWarn", {
          max: MAX_TASK_ATTACH_COUNT,
          defaultValue: `最多可上传 ${MAX_TASK_ATTACH_COUNT} 份文件`,
        }),
        "warn",
      );
      return;
    }
    const batch = incoming.slice(0, slotsLeft);
    if (incoming.length > slotsLeft) {
      toast(
        t("aiTeamModal.maxFilesClippedWarn", {
          max: MAX_TASK_ATTACH_COUNT,
          kept: slotsLeft,
          defaultValue: `最多可上传 ${MAX_TASK_ATTACH_COUNT} 份文件，已截取前 ${slotsLeft} 份`,
        }),
        "warn",
      );
    }
    setUploadingCount((c) => c + 1);
    try {
      const parsedDocs: TaskUploadedDoc[] = [];
      for (const file of batch) {
        if (draftEpochRef.current !== epoch) return;
        try {
          const doc = await parseUploadedTaskFile(file, t);
          if (draftEpochRef.current !== epoch) return;
          parsedDocs.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            ...doc,
          });
        } catch (err) {
          if (draftEpochRef.current !== epoch) return;
          toast(
            err instanceof Error
              ? err.message
              : t("aiTeamModal.uploadFailed", {
                  name: file.name,
                  defaultValue: `上传「${file.name}」失败`,
                }),
            "error",
          );
        }
      }
      if (draftEpochRef.current === epoch && parsedDocs.length > 0) {
        setAttachFiles((prev) => [...prev, ...parsedDocs]);
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    }
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    void ingestFiles(files);
  };

  const handleSubmit = async () => {
    const raw = promptText.trim();
    if (!raw && attachFiles.length === 0) {
      toast(
        t(
          "aiTeamModal.emptyTaskWarn",
          "先写几句要让 AI 团队做什么，或上传任务资料文件",
        ),
        "warn",
      );
      return;
    }
    if (overCharLimit) {
      toast(
        t("aiTeamModal.totalCharsExceededWarn", {
          current: combinedAttachmentText.length,
          max: MAX_TASK_INPUT_CHARS,
          defaultValue: `已上传资料合计 ${combinedAttachmentText.length} 字，超过 ${MAX_TASK_INPUT_CHARS} 字上限，请移除或精简部分文件后再提交`,
        }),
        "warn",
      );
      return;
    }
    const primaryFileName = attachFiles[0]?.name;
    const inputDocName =
      attachFiles.length === 0
        ? "任务输入资料.md"
        : attachFiles.length === 1
        ? attachFiles[0].name
        : t("aiTeamModal.multiDocName", {
            first: attachFiles[0].name,
            count: attachFiles.length,
            defaultValue: `${attachFiles[0].name} 等 ${attachFiles.length} 份文件`,
          }).slice(0, 200);
    const title = customTitle.trim() || extractTaskTitle(raw, primaryFileName);
    setSubmitting(true);
    try {
      const res = await aiTeamApi.createTask({
        name: title,
        goal: raw,
        input_doc_name: inputDocName,
        input_content: combinedAttachmentText,
        approver_user_id: approverId || undefined,
        team_id: activeTeamId || undefined,
        member_agent_ids:
          selectedRoleIds.length > 0 ? selectedRoleIds : undefined,
        code_source_id: codeSelection?.source_id || undefined,
        code_branch: codeSelection?.branch || undefined,
        code_subdirectory: codeSelection?.subdirectory || undefined,
      });
      toast(`已交给 AI 团队处理「${title}」`, "success");
      onCreated(res);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "创建任务失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const roleMap = new Map(availableRoles.map((r) => [r.agent_id, r]));

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      okButtonProps={{ disabled: uploadingFiles || overCharLimit }}
      confirmLoading={submitting}
      title="把一件事交给 AI 团队"
      okText="交给 AI 团队"
      width={620}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div style={{ fontSize: 12.5, color: "var(--fn-text-secondary)" }}>
          提出需求后，AI
          会自动邀请相关同事一起修改和确认（也可指定他人最终确认），大家确认前不会自己直接通过。
        </div>

        <div
          data-testid="new-task-composer-box"
          onDragEnter={(e) => {
            if (e.dataTransfer?.types?.includes("Files")) {
              e.preventDefault();
              setDragActive(true);
            }
          }}
          onDragOver={(e) => {
            if (e.dataTransfer?.types?.includes("Files")) {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDragActive(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const dropped = Array.from(e.dataTransfer?.files ?? []);
            if (dropped.length > 0) {
              void ingestFiles(dropped);
            }
          }}
          style={{
            borderRadius: 12,
            border: dragActive
              ? "1.5px dashed var(--fn-color-brand, #4f46e5)"
              : overCharLimit
              ? "1px solid #ef4444"
              : "1px solid var(--fn-border-primary, #d9d9d9)",
            background: dragActive
              ? "rgba(79, 70, 229, 0.04)"
              : "var(--fn-bg-elevated, #ffffff)",
            padding: "8px 10px",
            transition: "border-color 150ms ease, background 150ms ease",
          }}
        >
          <Input.TextArea
            rows={4}
            variant="borderless"
            style={{ padding: "2px 2px 6px", resize: "vertical" }}
            placeholder={t(
              "aiTeamModal.taskGoalPlaceholder",
              "说说要做什么、给谁看、有哪些必须满足的要求……支持直接拖入或粘贴文件到此处上传",
            )}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            onPaste={(e) => {
              const pastedFiles = Array.from(e.clipboardData?.files ?? []);
              if (pastedFiles.length > 0) {
                e.preventDefault();
                void ingestFiles(pastedFiles);
              }
            }}
          />

          {attachFiles.length > 0 && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                padding: "4px 2px 6px",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {attachFiles.map((f) => (
                  <Tag
                    key={f.id}
                    closable={!uploadingFiles && !submitting}
                    color="processing"
                    style={{ margin: 0 }}
                    onClose={() =>
                      setAttachFiles((prev) =>
                        prev.filter((item) => item.id !== f.id),
                      )
                    }
                  >
                    📎 {f.name}（
                    {t("aiTeamModal.charCountLabel", {
                      count: f.content.length,
                      defaultValue: `${f.content.length} 字`,
                    })}
                    {f.truncated
                      ? ` · ${t("aiTeamModal.truncatedBadge", "已截断")}`
                      : ""}
                    ）
                  </Tag>
                ))}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: overCharLimit
                    ? "#dc2626"
                    : "var(--fn-text-tertiary, #5b6678)",
                }}
              >
                {overCharLimit
                  ? t("aiTeamModal.totalCharsExceededHint", {
                      files: attachFiles.length,
                      current: combinedAttachmentText.length,
                      max: MAX_TASK_INPUT_CHARS,
                      defaultValue: `已上传 ${attachFiles.length} 份文件，合计 ${combinedAttachmentText.length} / ${MAX_TASK_INPUT_CHARS} 字（超出上限，请先移除部分文件）`,
                    })
                  : t("aiTeamModal.totalCharsSummary", {
                      files: attachFiles.length,
                      current: combinedAttachmentText.length,
                      max: MAX_TASK_INPUT_CHARS,
                      defaultValue: `共 ${attachFiles.length} 份文件 · 合计 ${combinedAttachmentText.length} / ${MAX_TASK_INPUT_CHARS} 字`,
                    })}
              </div>
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              paddingTop: 6,
              borderTop: "1px solid var(--fn-border-secondary, #f3f4f6)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 6,
              }}
            >
              <label
                className={styles.iconChipBtn}
                style={{
                  cursor: uploadingFiles ? "not-allowed" : "pointer",
                  opacity: uploadingFiles ? 0.65 : 1,
                }}
              >
                <Paperclip size={13} />
                <span>
                  {uploadingFiles
                    ? t("aiTeamModal.parsingFiles", "正在解析文件…")
                    : t(
                        "aiTeamModal.uploadFilesBtn",
                        "上传文件（支持 PDF / Word / Excel / PPTX / MD / TXT / CSV）",
                      )}
                </span>
                <input
                  type="file"
                  multiple
                  disabled={uploadingFiles || submitting}
                  accept={TASK_FILE_ACCEPT}
                  style={{ display: "none" }}
                  onChange={handleFile}
                />
              </label>

              <CodeSourcePicker
                activeTeamId={activeTeamId}
                value={codeSelection}
                sources={codeSources}
                onSourcesChanged={onCodeSourcesChanged}
                onChange={setCodeSelection}
                allowQuickClear
                disabled={submitting}
                openSignal={codePickerOpenSignal}
                toast={toast}
              />
            </div>

            <span
              style={{
                fontSize: 11.5,
                color: dragActive
                  ? "var(--fn-color-brand, #4f46e5)"
                  : "var(--fn-text-tertiary, #5b6678)",
              }}
            >
              {dragActive
                ? t("aiTeamModal.dropReleaseHint", "松开鼠标即可上传文件")
                : t("aiTeamModal.dropOrPasteHint", "可拖拽或粘贴文件到框内")}
            </span>
          </div>
        </div>

        {!codeSelection &&
          !codeHintDismissed &&
          looksLikeCodeTask(promptText) && (
            <div
              className={codePickerStyles.codeHintBanner}
              data-testid="new-task-code-intent-hint"
            >
              <span>
                检测到这可能是研发任务。关联代码后，AI
                才能读取项目结构和所选分支；不关联也可继续。
              </span>
              <Space size={6}>
                <Button
                  size="small"
                  type="primary"
                  ghost
                  onClick={() => setCodePickerOpenSignal((n) => n + 1)}
                >
                  选择代码项目
                </Button>
                <Button
                  size="small"
                  type="text"
                  onClick={() => setCodeHintDismissed(true)}
                >
                  暂不关联
                </Button>
              </Space>
            </div>
          )}

        {users.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
            }}
          >
            <Select
              size="small"
              style={{ minWidth: 260 }}
              value={approverId || users[0]?.id}
              onChange={(val) => setApproverId(val)}
              options={users.map((u) => {
                const uname = u.display_name || u.username;
                const isMe = u.id === currentUserId;
                return {
                  value: u.id,
                  label: `最终确认：${uname}（${
                    isMe ? "同事确认后我来通过" : "指定由他最终确认"
                  }）`,
                };
              })}
            />
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
            点一个示例可快速填入：
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {STARTER_EXAMPLES.map((ex) => (
              <button
                key={ex.id}
                type="button"
                className={styles.miniBtn}
                onClick={() => setPromptText(ex.prompt)}
              >
                {ex.title}
              </button>
            ))}
          </div>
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
            <span
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <ChevronRight
                size={13}
                style={{
                  transform: advancedOpen ? "rotate(90deg)" : "rotate(0deg)",
                  transition: "transform 180ms ease",
                }}
              />
              可选设置（自定义任务标题 / 调整 AI 成员顺序）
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
                  onChange={(e) => setCustomTitle(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 12, marginBottom: 6 }}>
                  参与的 AI 成员及顺序（已选 {selectedRoleIds.length} 个）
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
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {selectedRoleIds.map((aid, idx) => (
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
            </div>
          )}
        </div>
      </Space>
    </Modal>
  );
}

/* ── 4. Layer-1 Pre-Approval Execution Checklist Modal ──────────────────── */

export function ApproveExecutionModal({
  open,
  taskName,
  plan,
  approving,
  onClose,
  onConfirm,
}: {
  open: boolean;
  taskName: string;
  plan: AiTeamExecutionPlan | null;
  approving: boolean;
  onClose: () => void;
  onConfirm: (confirmedHighRisk: boolean) => void;
}) {
  const [checkedHighRisk, setCheckedHighRisk] = useState(false);
  const requiresCheck = Boolean(
    plan && (plan.has_high_risk || plan.steps.some((s) => !s.reversible)),
  );

  useEffect(() => {
    if (open) {
      setCheckedHighRisk(!requiresCheck);
    }
  }, [open, requiresCheck]);

  if (!plan) return null;

  const canStart = !requiresCheck || checkedHighRisk;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="确认交由 AI 执行"
      width={640}
      footer={
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
          }}
        >
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={onClose}
          >
            先不执行，回去再看
          </button>
          <button
            type="button"
            disabled={!canStart || approving}
            className={styles.btnPrimary}
            onClick={() => onConfirm(checkedHighRisk)}
          >
            {approving ? "提交中…" : "确认并开始（8 秒内可撤回）"}
          </button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ fontSize: 13, color: "var(--fn-text-secondary)" }}>
          批准《<strong>{taskName}</strong>》后，AI
          将按顺序执行以下动作，请先核对影响范围：
        </div>

        <div className={styles.execActionList}>
          {plan.steps.map((s, idx) => (
            <div key={s.id} className={styles.execActionRow}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{ fontWeight: 700, color: "var(--fn-text-primary)" }}
                >
                  {idx + 1}. {s.label}
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: "var(--fn-text-secondary)",
                    marginTop: 2,
                  }}
                >
                  {s.risk_note}
                </div>
              </div>
              <span
                className={`${styles.riskTag} ${
                  s.risk === "high" || !s.reversible
                    ? styles.riskHigh
                    : s.risk === "medium"
                    ? styles.riskMid
                    : styles.riskLow
                }`}
              >
                {`${
                  s.risk === "high"
                    ? "高风险"
                    : s.risk === "medium"
                    ? "中风险"
                    : "低风险"
                } · ${s.reversible ? "可撤回" : "不可自动撤回"}`}
              </span>
            </div>
          ))}
        </div>

        {requiresCheck && (
          <label
            className={styles.checkLabel}
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              background: "var(--fn-bg-danger-light, #fef2f2)",
              border: "1px solid rgba(220, 38, 38, 0.28)",
              color: "var(--fn-text-primary)",
              fontWeight: 600,
            }}
          >
            <input
              type="checkbox"
              checked={checkedHighRisk}
              onChange={(e) => setCheckedHighRisk(e.target.checked)}
            />
            <span>我已核对以上动作和影响范围，确认由 AI 执行</span>
          </label>
        )}

        <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
          安全提示：批准后仍有 <strong>8 秒可撤回时间</strong>
          ，开始执行后也可随时点「紧急停止」。
        </div>
      </div>
    </Modal>
  );
}

/* ── 5. Transfer Final Approver Modal ("换人确认") ──────────────────────── */

export function TransferApproverModal({
  open,
  currentApproverId,
  users,
  onClose,
  onSelectApprover,
}: {
  open: boolean;
  currentApproverId: number;
  users: AiTeamUser[];
  onClose: () => void;
  onSelectApprover: (userId: number) => Promise<void>;
}) {
  const candidates = users.filter((u) => u.id !== currentApproverId);
  const [busyId, setBusyId] = useState<number | null>(null);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="指定最终确认人"
      width={500}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 13, color: "var(--fn-text-secondary)" }}>
          指定后由他负责最后点「确认并交给 AI
          执行」，原发起人和其他同事继续在任务里一起看和修改。
        </div>
        {candidates.map((c) => {
          const uname = c.display_name || c.username;
          return (
            <button
              key={c.id}
              type="button"
              disabled={busyId !== null}
              className={styles.dropdownItem}
              style={{
                border: "1px solid var(--fn-border-primary, #e5e7eb)",
                padding: "10px 12px",
                borderRadius: 10,
              }}
              onClick={() => {
                setBusyId(c.id);
                void onSelectApprover(c.id).finally(() => setBusyId(null));
              }}
            >
              <HumanAvatar userId={c.id} name={uname} size="md" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>
                  {uname} · {c.role_title || c.job_title}
                </div>
                {c.responsibility && (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: "var(--fn-text-secondary)",
                    }}
                  >
                    {c.responsibility}
                  </div>
                )}
              </div>
              <span
                style={{
                  color: "var(--fn-color-brand, #4f46e5)",
                  fontWeight: 600,
                }}
              >
                {busyId === c.id ? "切换中…" : "由他确认"}
              </span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/* ── 6. Post-Approval Optional Distill Experience Modal ──────────────────── */

export function RememberExperienceModal({
  open,
  userName,
  initialSentence,
  onClose,
  onSave,
}: {
  open: boolean;
  userName: string;
  initialSentence: string;
  onClose: () => void;
  onSave: (sentence: string) => Promise<void>;
}) {
  const [text, setText] = useState(initialSentence);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setText(initialSentence);
  }, [open, initialSentence]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="已完成！顺手记一条团队经验？"
      okText="记住这条"
      cancelText="这次不用"
      confirmLoading={saving}
      onOk={() => {
        if (!text.trim()) {
          onClose();
          return;
        }
        setSaving(true);
        void onSave(text.trim()).finally(() => setSaving(false));
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 13, color: "var(--fn-text-secondary)" }}>
          将带着 <strong>{userName}</strong>{" "}
          的署名存进「团队要求」，下次同事派类似任务时 AI 会自动按这条来做：
        </div>
        <Input.TextArea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
    </Modal>
  );
}

/* ── 7. Citation Provenance Drawer ──────────────────────────────────────── */

export function CitationProvenanceDrawer({
  msgPk,
  onClose,
  onEditRequirement,
}: {
  msgPk: number | null;
  onClose: () => void;
  onEditRequirement?: (ctx: AiTeamCitationContext) => void;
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
        if (alive) setErr(e instanceof Error ? e.message : "加载来源记录失败");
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
      width={520}
      title={data ? `要求来源 · ${data.owner_name}` : "要求来源"}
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
                仅原作者可修改此条团队要求
              </span>
            ) : onEditRequirement ? (
              <Button type="primary" onClick={() => onEditRequirement(data)}>
                {data.requirement ? "修改要求" : "记为团队要求"}
              </Button>
            ) : null}
            <Button onClick={onClose}>关闭</Button>
          </div>
        ) : null
      }
    >
      {loading && <Skeleton active paragraph={{ rows: 4 }} />}
      {err && <Alert type="error" message={err} />}
      {data && !loading && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: "var(--fn-color-brand-bg, rgba(79, 70, 229, 0.06))",
              fontSize: 13,
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "center",
            }}
          >
            <strong>{data.thread_title}</strong>
            <Tag>已有 {data.referenced_task_count} 个任务参考</Tag>
          </div>
          {data.context_messages.map((m) => (
            <div
              key={m.msg_pk}
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: m.is_target
                  ? "1.5px solid var(--fn-color-brand, #4f46e5)"
                  : "1px solid var(--fn-border-primary, #e5e7eb)",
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
                <strong>{m.speaker}</strong>
                <span style={{ opacity: 0.65 }}>{m.time_label}</span>
              </div>
              <div
                style={{
                  fontSize: 14,
                  lineHeight: 1.65,
                  whiteSpace: "pre-wrap",
                }}
              >
                {m.text}
              </div>
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}

/* ── 8. Create / Edit Team Requirement Modal ────────────────────────────── */

export function RequirementModal({
  target,
  activeTeamId,
  onClose,
  onDone,
  toast,
}: {
  target: {
    mode: "confirm" | "edit";
    thread_id?: string;
    msg_pk?: number;
    project_id: string;
    req_id?: string;
    title: string;
    statement: string;
  } | null;
  activeTeamId?: string | null;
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
    if (!revoke && !statement.trim()) {
      toast("请填写具体要求内容", "warn");
      return;
    }
    setSaving(true);
    try {
      if (target.mode === "edit" && target.req_id) {
        const res = await aiTeamApi.updateRequirement(target.req_id, {
          title: revoke ? undefined : title.trim() || undefined,
          statement: revoke ? undefined : statement.trim(),
          revoke,
        });
        toast(
          revoke
            ? "已停用此条团队要求"
            : res.alerted_groups.length > 0
            ? `团队要求已更新，已提醒 ${res.alerted_groups.length} 个进行中的任务同步改一版`
            : "团队要求已更新",
          "success",
        );
      } else {
        await aiTeamApi.promoteMyAiRule({
          title:
            title.trim() || statement.trim().slice(0, 18) || "新增团队要求",
          statement: statement.trim(),
          thread_id: target.thread_id,
          msg_pk: target.msg_pk,
          project_id: target.project_id || "default",
          team_id: activeTeamId,
        });
        toast("已记为团队要求，新任务会自动按此执行", "success");
      }
      onDone();
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(target)}
      onCancel={onClose}
      title={target?.mode === "edit" ? "修改我的团队要求" : "新增团队要求"}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <div>
            {target?.mode === "edit" && (
              <Popconfirm
                title="确认停用这条团队要求？"
                okText="确认停用"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleSave(true)}
              >
                <Button danger loading={saving}>
                  停用此要求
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
              {target?.mode === "edit" ? "保存并提醒相关任务" : "保存要求"}
            </Button>
          </Space>
        </div>
      }
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        {target?.mode === "edit" && (
          <div style={{ fontSize: 12.5, color: "var(--fn-text-secondary)" }}>
            保存后，正在进行中且参考了这条要求的任务会收到更新提醒，可一键按新要求改一版。
          </div>
        )}
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>要求标题</div>
          <Input
            placeholder="例如：积分兑换必须防止重复扣减"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>具体内容</div>
          <Input.TextArea
            rows={4}
            placeholder="写清楚遇到什么场景必须怎么做…"
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
          />
        </div>
      </Space>
    </Modal>
  );
}

/* ── 9. Edit Team Experience Modal (Simplified Plain Chinese) ───────────── */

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
  const [steps, setSteps] = useState("");
  const [appWhen, setAppWhen] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!exp) return;
    setTitle(exp.title);
    setSteps(exp.action_steps);
    setAppWhen(exp.applicable_when);
  }, [exp]);

  const handlePublish = async () => {
    if (!exp) return;
    setSaving(true);
    try {
      await aiTeamApi.publishExperience(exp.exp_id, {
        title: title.trim(),
        applicable_when: appWhen.trim() || "同类团队任务",
        not_applicable_when: exp.not_applicable_when || "无关场景",
        action_steps: steps.trim(),
      });
      toast("团队经验已保存生效，后续相关任务会自动参考", "success");
      onSaved();
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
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
      title="修改总结的经验"
      okText="保存生效"
      width={540}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>经验标题</div>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>具体做法</div>
          <Input.TextArea
            rows={4}
            value={steps}
            onChange={(e) => setSteps(e.target.value)}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4 }}>适用场景（可选）</div>
          <Input value={appWhen} onChange={(e) => setAppWhen(e.target.value)} />
        </div>
      </Space>
    </Modal>
  );
}

/* ── 10. Cite Team Requirement Picker Modal ("引用团队要求到当前任务") ──── */

export function CitePickerModal({
  open,
  requirements,
  attachedReqIds,
  onClose,
  onAttachReq,
}: {
  open: boolean;
  requirements: AiTeamRequirement[];
  attachedReqIds: Set<string>;
  onClose: () => void;
  onAttachReq: (reqId: string) => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const activeReqs = requirements
    .filter((r) => r.status === "active")
    .filter((r) => {
      if (!q.trim()) return true;
      const kw = q.trim().toLowerCase();
      return (
        r.title.toLowerCase().includes(kw) ||
        r.statement.toLowerCase().includes(kw) ||
        (r.confirmed_by_name || "").toLowerCase().includes(kw)
      );
    });

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      title="引用团队要求到当前任务"
      width={560}
    >
      <Input.Search
        placeholder="搜索要求标题、内容或提出人…"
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
        {activeReqs.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", opacity: 0.65 }}>
            暂无生效中的团队要求
          </div>
        ) : (
          activeReqs.map((item) => {
            const added = attachedReqIds.has(item.req_id);
            return (
              <div
                key={item.req_id}
                style={{
                  padding: "11px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--fn-border-primary, #e5e7eb)",
                  background: "var(--fn-bg-secondary, #f7f8fa)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    marginBottom: 4,
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 700 }}>
                    {item.confirmed_by_name}：{item.title}
                  </span>
                  <Button
                    size="small"
                    type={added ? "default" : "primary"}
                    disabled={added}
                    onClick={() => {
                      void onAttachReq(item.req_id).then(onClose);
                    }}
                  >
                    {added ? "已加入" : "+ 加入参考"}
                  </Button>
                </div>
                <div
                  style={{
                    fontSize: 12.5,
                    color: "var(--fn-text-secondary)",
                  }}
                >
                  {item.statement}
                </div>
              </div>
            );
          })
        )}
      </div>
    </Modal>
  );
}

/* ── 11. Direct Manual Edit Modal ("直接编辑成果内容") ──────────────────── */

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
  const [contentMd, setContentMd] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !task) return;
    setContentMd(latestVersion?.content_md || `# ${task.name}\n\n`);
  }, [open, task, latestVersion]);

  const handleSubmit = async () => {
    if (!task) return;
    if (!contentMd.trim()) {
      toast("内容不能为空", "warn");
      return;
    }
    setSubmitting(true);
    try {
      const res = await aiTeamApi.createDeliverable(task.group_id, {
        title: latestVersion?.title || task.name,
        content_md: contentMd,
        page_summary: `人工直接编辑 · ${contentMd.trim().length} 字`,
        input_doc_name: latestVersion?.input_doc_name || "直接编辑稿.md",
      });
      toast(`已保存第 ${res.version} 版`, "success");
      await onSubmitted(res.version);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open && Boolean(task)}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      confirmLoading={submitting}
      title="直接编辑成果内容"
      okText="保存为新版本"
      cancelText="取消"
      width={680}
    >
      <Input.TextArea
        rows={15}
        value={contentMd}
        onChange={(e) => setContentMd(e.target.value)}
        style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
      />
    </Modal>
  );
}
