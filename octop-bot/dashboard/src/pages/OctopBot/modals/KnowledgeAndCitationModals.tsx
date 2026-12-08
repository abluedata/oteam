import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Drawer,
  Input,
  Modal,
  Popconfirm,
  Skeleton,
  Space,
  Tag,
} from "antd";
import {
  aiTeamApi,
  type AiTeamCitationContext,
  type AiTeamExperience,
  type AiTeamRequirement,
} from "../../../api/modules/octopBot";
import type { ToastFn } from "./modalHelpers";

export interface RememberExperienceModalProps {
  open: boolean;
  userName: string;
  initialSentence: string;
  onClose: () => void;
  onSave: (sentence: string) => Promise<void>;
}

export function RememberExperienceModal({
  open,
  userName,
  initialSentence,
  onClose,
  onSave,
}: RememberExperienceModalProps) {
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

export interface CitationProvenanceDrawerProps {
  msgPk: number | null;
  onClose: () => void;
  onEditRequirement?: (ctx: AiTeamCitationContext) => void;
}

export function CitationProvenanceDrawer({
  msgPk,
  onClose,
  onEditRequirement,
}: CitationProvenanceDrawerProps) {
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

export interface RequirementModalTarget {
  mode: "confirm" | "edit";
  thread_id?: string;
  msg_pk?: number;
  project_id: string;
  req_id?: string;
  title: string;
  statement: string;
}

export interface RequirementModalProps {
  target: RequirementModalTarget | null;
  activeTeamId?: string | null;
  onClose: () => void;
  onDone: () => void;
  toast: ToastFn;
}

export function RequirementModal({
  target,
  activeTeamId,
  onClose,
  onDone,
  toast,
}: RequirementModalProps) {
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

export interface ExperienceEditModalProps {
  exp: AiTeamExperience | null;
  onClose: () => void;
  onSaved: () => void;
  toast: ToastFn;
}

export function ExperienceEditModal({
  exp,
  onClose,
  onSaved,
  toast,
}: ExperienceEditModalProps) {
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

export interface CitePickerModalProps {
  open: boolean;
  requirements: AiTeamRequirement[];
  attachedReqIds: Set<string>;
  onClose: () => void;
  onAttachReq: (reqId: string) => Promise<void>;
}

export function CitePickerModal({
  open,
  requirements,
  attachedReqIds,
  onClose,
  onAttachReq,
}: CitePickerModalProps) {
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
