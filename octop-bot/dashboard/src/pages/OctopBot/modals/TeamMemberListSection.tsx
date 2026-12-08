import { useEffect, useState } from "react";
import { Button, Input, Popconfirm, Select } from "antd";
import { Trash2, UserPlus } from "lucide-react";
import { aiTeamApi, type AiTeamUser } from "../../../api/modules/octopBot";
import { userGroupsApi } from "../../../api/modules/userGroups";
import { usersApi } from "../../../api/modules/users";
import {
  buildInitialDutyDrafts,
  collectChangedMemberDuties,
  filterAddableUserOptions,
  type DirectoryUserRow,
  type MemberDutyDraft,
  type ToastFn,
} from "./modalHelpers";

export interface TeamMemberListSectionProps {
  open: boolean;
  currentTeamId: string;
  currentUserId?: number;
  members: AiTeamUser[];
  canManageGroups: boolean;
  canInvite: boolean;
  onChanged: () => void;
  toast: ToastFn;
}

export function TeamMemberListSection({
  open,
  currentTeamId,
  currentUserId,
  members,
  canManageGroups,
  canInvite,
  onChanged,
  toast,
}: TeamMemberListSectionProps) {
  const [dutyDrafts, setDutyDrafts] = useState<Record<number, MemberDutyDraft>>(
    {},
  );
  const [savingDuties, setSavingDuties] = useState(false);
  const [allUsers, setAllUsers] = useState<DirectoryUserRow[]>([]);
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

  useEffect(() => {
    if (!open || !canInvite || !canManageGroups) return;
    let cancelled = false;
    usersApi
      .list<DirectoryUserRow>()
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
    if (!open) return;
    setDutyDrafts(buildInitialDutyDrafts(members));
  }, [open, members]);

  const handleSaveDuties = async () => {
    if (!currentTeamId) return;
    setSavingDuties(true);
    try {
      const updates = collectChangedMemberDuties(members, dutyDrafts);
      for (const item of updates) {
        await aiTeamApi.updateMemberDuty(currentTeamId, item.userId, {
          role_title: item.role_title,
          responsibility: item.responsibility,
        });
      }
      toast("成员岗位分工已保存，AI 会按最新职责自动拉对人确认", "success");
      onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存成员职责失败", "error");
    } finally {
      setSavingDuties(false);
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

  if (
    !(members.length > 0 || (canManageGroups && canInvite)) ||
    !currentTeamId
  ) {
    return null;
  }

  return (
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
                  canManageGroups && mb.id !== currentUserId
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
              {canManageGroups && mb.id !== currentUserId && (
                <Popconfirm
                  title={`确定将「${displayLabel}」移出当前团队？`}
                  okText="移出"
                  cancelText="取消"
                  onConfirm={() => void handleRemoveMember(mb.id, displayLabel)}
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
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Select
              size="small"
              showSearch
              allowClear
              style={{ flex: 1 }}
              placeholder="选择已有账号手动加入当前团队"
              optionFilterProp="label"
              value={selectedAddUserId}
              onChange={(v) => setSelectedAddUserId(v)}
              options={filterAddableUserOptions(allUsers, members)}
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
  );
}
