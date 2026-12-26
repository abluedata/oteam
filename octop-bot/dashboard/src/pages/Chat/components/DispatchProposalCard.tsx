import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  Send,
  ShieldCheck,
} from "lucide-react";
import { Button, Checkbox, Input, Tag } from "antd";
import { useTranslation } from "react-i18next";
import { type WorkspaceBinding } from "../../../api/modules/organizationMessages";
import { workspacesApi } from "../../../api/modules/workspaces";
import type {
  DispatchProposal,
  DispatchProposalWorkspace,
  WorkspaceMountMode,
} from "../utils/dispatchProposal";
import styles from "./DispatchProposalCard.module.less";

const DISPATCHED_KEY = "oteam:dispatched-proposals";

function readDispatched(proposalId: string): boolean {
  try {
    const raw = sessionStorage.getItem(DISPATCHED_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.includes(proposalId);
  } catch {
    return false;
  }
}

function markDispatched(proposalId: string): void {
  try {
    const raw = sessionStorage.getItem(DISPATCHED_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    const next = Array.from(new Set([...list.slice(-100), proposalId]));
    sessionStorage.setItem(DISPATCHED_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures in restricted webviews.
  }
}

export interface DispatchProposalConfirmPayload {
  instruction: string;
  bindings: WorkspaceBinding[];
  collaboration: "auto" | "single" | "team";
}

interface DispatchProposalCardProps {
  proposal: DispatchProposal;
  onConfirm?: (payload: DispatchProposalConfirmPayload) => Promise<boolean>;
}

function statusTag(
  status: DispatchProposalWorkspace["status"],
  t: ReturnType<typeof useTranslation>["t"],
) {
  if (status === "authorized") {
    return (
      <Tag color="green" style={{ margin: 0 }}>
        {t("dispatchProposal.authorized", "已授权")}
      </Tag>
    );
  }
  if (status === "needs_grant") {
    return (
      <Tag color="gold" style={{ margin: 0 }}>
        {t("dispatchProposal.needsGrant", "待授权")}
      </Tag>
    );
  }
  if (status === "unregistered") {
    return (
      <Tag color="blue" style={{ margin: 0 }}>
        {t("dispatchProposal.unregistered", "待登记并授权")}
      </Tag>
    );
  }
  return (
    <Tag color="red" style={{ margin: 0 }}>
      {t("dispatchProposal.invalid", "目录无效")}
    </Tag>
  );
}

export default function DispatchProposalCard({
  proposal,
  onConfirm,
}: DispatchProposalCardProps) {
  const { t } = useTranslation();
  const [summary, setSummary] = useState(proposal.summary);
  const [items, setItems] = useState<DispatchProposalWorkspace[]>(
    proposal.workspaces,
  );
  const [selected, setSelected] = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {};
    proposal.workspaces.forEach((ws, idx) => {
      init[idx] = ws.status !== "invalid" && ws.warning !== "parent_directory";
    });
    return init;
  });
  const [modes, setModes] = useState<Record<number, WorkspaceMountMode>>(() => {
    const init: Record<number, WorkspaceMountMode> = {};
    proposal.workspaces.forEach((ws, idx) => {
      init[idx] = ws.mode;
    });
    return init;
  });
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    proposal.questions.forEach((q) => {
      init[q.id] = q.default;
    });
    return init;
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [dispatched, setDispatched] = useState(() =>
    readDispatched(proposal.proposal_id),
  );

  const chosen = items
    .map((ws, idx) => ({ ws, idx }))
    .filter(({ ws, idx }) => selected[idx] && ws.status !== "invalid");
  const needsAuth = chosen.some(
    ({ ws }) => ws.status === "needs_grant" || ws.status === "unregistered",
  );
  const canConfirm =
    Boolean(onConfirm) && !dispatched && summary.trim().length > 0;

  async function handleConfirm() {
    if (!onConfirm || submitting || dispatched) return;
    setError("");
    setSubmitting(true);
    try {
      const updated = [...items];
      const bindings: WorkspaceBinding[] = [];
      for (const { ws, idx } of chosen) {
        let workspaceId = ws.workspace_id;
        if (ws.status === "unregistered") {
          const created = await workspacesApi.create({
            location: ws.location,
            name: ws.name || undefined,
          });
          workspaceId = created.id;
          updated[idx] = {
            ...ws,
            workspace_id: workspaceId,
            status: "needs_grant",
            exists: true,
          };
          setItems([...updated]);
        }
        if (updated[idx].status === "needs_grant") {
          await workspacesApi.setDelegation(workspaceId, true);
          updated[idx] = {
            ...updated[idx],
            workspace_id: workspaceId,
            status: "authorized",
          };
          setItems([...updated]);
        }
        bindings.push({
          workspace_id: workspaceId,
          ...(ws.alias && chosen.length > 1 ? { alias: ws.alias } : {}),
          mode: modes[idx] ?? ws.mode,
        });
      }
      const answerLines = proposal.questions
        .map((q) => {
          const pick = answers[q.id];
          return pick ? `- ${q.label}：${pick}` : "";
        })
        .filter(Boolean);
      const instruction = [
        summary.trim(),
        answerLines.length
          ? `\n${t(
              "dispatchProposal.confirmedChoices",
              "已确认选项：",
            )}\n${answerLines.join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, 4000);
      const ok = await onConfirm({
        instruction,
        bindings,
        collaboration: proposal.collaboration,
      });
      if (ok) {
        markDispatched(proposal.proposal_id);
        setDispatched(true);
      }
    } catch {
      setError(
        t(
          "dispatchProposal.authFailed",
          "未能完成工作区登记或授权，请检查目录路径与权限后重试。",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className={styles.card}
      data-testid={`dispatch-proposal-card-${proposal.proposal_id}`}
      aria-label={t("dispatchProposal.title", "派活确认草案")}
    >
      <div className={styles.header}>
        <span className={styles.icon} aria-hidden>
          <FolderGit2 size={18} />
        </span>
        <div className={styles.titleWrap}>
          <span className={styles.title}>{proposal.title}</span>
          <span className={styles.subtitle}>
            {t(
              "dispatchProposal.subtitle",
              "确认后按以下独立挂载创建任务副本，完成后逐仓合并并报告冲突。",
            )}
          </span>
        </div>
      </div>

      <div className={styles.section}>
        <span className={styles.sectionLabel}>
          {t("dispatchProposal.brief", "任务摘要（可微调）")}
        </span>
        <Input.TextArea
          value={summary}
          disabled={submitting || dispatched || !onConfirm}
          autoSize={{ minRows: 2, maxRows: 6 }}
          maxLength={4000}
          onChange={(e) => setSummary(e.target.value)}
          aria-label={t("dispatchProposal.brief", "任务摘要（可微调）")}
        />
      </div>

      {items.length > 0 && (
        <div className={styles.section}>
          <span className={styles.sectionLabel}>
            {t("dispatchProposal.workspaces", "挂载工作区")}
          </span>
          <div className={styles.wsList}>
            {items.map((ws, idx) => {
              const disabled =
                submitting ||
                dispatched ||
                !onConfirm ||
                ws.status === "invalid";
              return (
                <div className={styles.wsRow} key={`${ws.alias}-${idx}`}>
                  <div className={styles.wsMain}>
                    <Checkbox
                      checked={
                        Boolean(selected[idx]) && ws.status !== "invalid"
                      }
                      disabled={disabled}
                      onChange={(e) =>
                        setSelected((prev) => ({
                          ...prev,
                          [idx]: e.target.checked,
                        }))
                      }
                      aria-label={ws.name || ws.location}
                    />
                    <div className={styles.wsMeta}>
                      <div className={styles.wsNameRow}>
                        <strong>{ws.name || ws.alias}</strong>
                        {items.length > 1 && ws.alias && (
                          <span className={styles.wsAlias}>{ws.alias}/</span>
                        )}
                        {statusTag(ws.status, t)}
                      </div>
                      <span
                        className={styles.wsPath}
                        title={ws.location || ws.display_path}
                      >
                        {ws.display_path || ws.location}
                      </span>
                      {ws.warning === "parent_directory" && (
                        <span className={styles.wsWarning}>
                          <AlertTriangle size={12} aria-hidden />
                          {t(
                            "dispatchProposal.parentWarning",
                            "该目录包含多个子仓库，建议仅勾选具体子仓库以遵循最小权限。",
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                  {ws.status !== "invalid" && (
                    <div
                      className={styles.wsControls}
                      role="radiogroup"
                      aria-label={`${ws.name || ws.alias} 权限`}
                    >
                      {(["write", "read"] as const).map((modeVal) => {
                        const active = (modes[idx] ?? ws.mode) === modeVal;
                        return (
                          <button
                            key={modeVal}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            disabled={disabled || !selected[idx]}
                            className={`${styles.modeBtn} ${
                              active
                                ? modeVal === "write"
                                  ? styles.modeBtnActiveWrite
                                  : styles.modeBtnActiveRead
                                : ""
                            }`}
                            onClick={() =>
                              setModes((prev) => ({ ...prev, [idx]: modeVal }))
                            }
                          >
                            {modeVal === "write"
                              ? t("dispatchProposal.modeWrite", "可写")
                              : t("dispatchProposal.modeRead", "只读")}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {proposal.questions.length > 0 && (
        <div className={styles.section}>
          <span className={styles.sectionLabel}>
            {t("dispatchProposal.questions", "待拍板选项")}
          </span>
          <div className={styles.questionList}>
            {proposal.questions.map((q) => (
              <div className={styles.question} key={q.id}>
                <span className={styles.questionLabel}>{q.label}</span>
                <div
                  className={styles.optionGroup}
                  role="radiogroup"
                  aria-label={q.label}
                >
                  {q.options.map((opt) => {
                    const active = answers[q.id] === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={submitting || dispatched || !onConfirm}
                        className={`${styles.optionChip} ${
                          active ? styles.optionChipSelected : ""
                        }`}
                        onClick={() =>
                          setAnswers((prev) => ({ ...prev, [q.id]: opt }))
                        }
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && <div className={styles.error}>{error}</div>}

      <div className={styles.footer}>
        <span className={styles.hint}>
          {needsAuth
            ? t(
                "dispatchProposal.authHint",
                "点击后将登记/长期授权所选工作区（可随时在工作区页撤回）。",
              )
            : t(
                "dispatchProposal.readyHint",
                "派活前会校验全局执行引擎模型可用性。",
              )}
        </span>
        {dispatched ? (
          <Tag
            icon={<CheckCircle2 size={13} />}
            color="success"
            style={{
              margin: 0,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            {t("dispatchProposal.dispatched", "已派活")}
          </Tag>
        ) : (
          <Button
            type="primary"
            size="small"
            icon={needsAuth ? <ShieldCheck size={14} /> : <Send size={14} />}
            loading={submitting}
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
          >
            {needsAuth
              ? t("dispatchProposal.authorizeAndDispatch", "授权并派活")
              : t("dispatchProposal.confirmDispatch", "确认派活")}
          </Button>
        )}
      </div>
    </section>
  );
}
