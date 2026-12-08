import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Select, Space, Tag } from "antd";
import { Copy, Plus, Users } from "lucide-react";
import type { AiTeamTeam, AiTeamUser } from "../../../api/modules/octopBot";
import { invitesApi, localInviteUrl } from "../../../api/modules/invites";
import { userGroupsApi } from "../../../api/modules/userGroups";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { userCan } from "../../../utils/permissions";
import type { ToastFn } from "./modalHelpers";
import { TeamMemberListSection } from "./TeamMemberListSection";

export interface TeamManagementModalProps {
  open: boolean;
  onClose: () => void;
  teams: AiTeamTeam[];
  members?: AiTeamUser[];
  activeTeamId?: string | null;
  onSelectTeam: (teamId: string | null) => void;
  onChanged: () => void;
  toast: ToastFn;
}

export function TeamManagementModal({
  open,
  onClose,
  teams,
  members = [],
  activeTeamId,
  onSelectTeam,
  onChanged,
  toast,
}: TeamManagementModalProps) {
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

  const currentTeamId = activeTeamId || teams[0]?.team_id || "";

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

        <TeamMemberListSection
          open={open}
          currentTeamId={currentTeamId}
          currentUserId={user?.id}
          members={members}
          canManageGroups={canManageGroups}
          canInvite={canInvite}
          onChanged={onChanged}
          toast={toast}
        />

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
