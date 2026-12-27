import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { Input, Modal } from "antd";
import {
  aiTeamApi,
  type AiTeamDeliverableVersion,
  type AiTeamExecutionPlan,
  type AiTeamTaskSummary,
  type AiTeamUser,
} from "../../../api/modules/octopBot";
import { HumanAvatar } from "../aiTeam/TaskBoardView";
import styles from "../AiTeamWorkspace.module.less";
import type { ToastFn } from "./modalHelpers";

export interface ApproveExecutionModalProps {
  open: boolean;
  taskName: string;
  plan: AiTeamExecutionPlan | null;
  approving: boolean;
  onClose: () => void;
  onConfirm: (confirmedHighRisk: boolean) => void;
}

export function ApproveExecutionModal({
  open,
  taskName,
  plan,
  approving,
  onClose,
  onConfirm,
}: ApproveExecutionModalProps) {
  const { t } = useTranslation();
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
      title={t("controlledGoal.acceptDocument", "确认验收交付物")}
      width={640}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={onClose}
          >
            先不验收，回去再看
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
          <strong>{taskName}</strong> ·{" "}
          {t(
            "controlledGoal.acceptScope",
            "仅核对并保存当前交付版本，不执行外部操作。",
          )}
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
            <span>
              {t(
                "controlledGoal.riskNotice",
                "我已核对高风险内容，知悉本次只保存验收结果，不执行外部操作",
              )}
            </span>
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

export interface TransferApproverModalProps {
  open: boolean;
  currentApproverId: number;
  users: AiTeamUser[];
  onClose: () => void;
  onSelectApprover: (userId: number) => Promise<void>;
}

export function TransferApproverModal({
  open,
  currentApproverId,
  users,
  onClose,
  onSelectApprover,
}: TransferApproverModalProps) {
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

export interface ManualDeliverableModalProps {
  open: boolean;
  task: AiTeamTaskSummary | null;
  latestVersion: AiTeamDeliverableVersion | null;
  onClose: () => void;
  onSubmitted: (newVersion: number) => Promise<void>;
  toast: ToastFn;
}

export function ManualDeliverableModal({
  open,
  task,
  latestVersion,
  onClose,
  onSubmitted,
  toast,
}: ManualDeliverableModalProps) {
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
        style={{ fontFamily: "var(--fn-font-mono)" }}
      />
    </Modal>
  );
}
