import { useState } from "react";
import { AlertTriangle, CheckCircle2, FolderGit2, Send } from "lucide-react";
import { Button, Checkbox, Tag } from "antd";
import { useTranslation } from "react-i18next";
import type { DispatchProposalConfirmPayload } from "../../../api/modules/organizationMessages";
export type { DispatchProposalConfirmPayload } from "../../../api/modules/organizationMessages";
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
  const items = proposal.workspaces;
  const followUp = proposal.action === "reopen";
  const [modes, setModes] = useState<Record<string, WorkspaceMountMode>>({});
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(proposal.questions.map((q) => [q.id, q.default])),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [dispatched, setDispatched] = useState(() =>
    readDispatched(proposal.proposal_id),
  );
  const stale =
    !proposal.version ||
    !proposal.action ||
    !proposal.original_text ||
    !proposal.expires_at ||
    proposal.expires_at <= Date.now() / 1000;
  const needsAuth = items.some((ws) => ws.status !== "authorized");
  const disabled = !onConfirm || submitting || dispatched || stale || needsAuth;
  const canConfirm = !disabled && items.every((ws) => modes[ws.workspace_id]);
  const action = proposal.interrupt
    ? t("dispatchProposal.interrupt", "请求打断并追加")
    : proposal.action === "append"
    ? t("dispatchProposal.append", "确认追加")
    : proposal.action === "reply"
    ? t("dispatchProposal.reply", "确认回答")
    : followUp
    ? t("dispatchProposal.reopen", "确认续聊")
    : t("dispatchProposal.confirmDispatch", "确认派活");

  const originLabel = t("dispatchProposal.origin", "原任务");
  // Keep the exact identifiers and source text in the expandable audit details.
  const preview = (text: string) =>
    proposal.task_id ? text.split(proposal.task_id).join(originLabel) : text;
  const title = followUp
    ? preview(proposal.task_title?.trim() || originLabel)
    : proposal.title;
  const request = followUp ? preview(proposal.summary) : proposal.summary;
  const details = (
    <>
      {proposal.task_id && (
        <span className={styles.title}>
          {followUp ? originLabel : t("dispatchProposal.task", "关联任务")} ·{" "}
          {proposal.task_title} ({proposal.task_id})
        </span>
      )}
      {proposal.question_text && (
        <span className={styles.title}>{proposal.question_text}</span>
      )}
      {Boolean(proposal.experts?.length) && (
        <span className={styles.title}>
          {t("dispatchProposal.experts", "执行专家")} ·{" "}
          {proposal.experts
            ?.map(({ name, agent_id, runner }) =>
              [name + " (" + agent_id + ")", runner]
                .filter(Boolean)
                .join(" · "),
            )
            .join(", ")}
        </span>
      )}
      {proposal.image_count && (
        <span className={styles.title}>
          {t("dispatchProposal.images", "本轮图片")} · {proposal.image_count}
        </span>
      )}
      {Boolean(proposal.public_sources?.length) && (
        <span className={styles.bodyText}>
          {t("dispatchProposal.publicSources", "公开资料只读查询")} ·{" "}
          {proposal.public_sources?.join(" · ")}
        </span>
      )}
      {proposal.runner && (
        <span className={styles.title}>
          {t("dispatchProposal.runner", "执行引擎")} · {proposal.runner}
        </span>
      )}
    </>
  );

  async function handleConfirm() {
    if (!canConfirm || !onConfirm || !proposal.version) return;
    setError("");
    setSubmitting(true);
    try {
      const ok = await onConfirm({
        proposal_id: proposal.proposal_id,
        version: proposal.version,
        workspace_modes: modes,
        answers,
      });
      if (ok) {
        markDispatched(proposal.proposal_id);
        setDispatched(true);
      }
    } catch {
      setError(t("chat.publishTask.coordinationUnconfirmed"));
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
          <span className={styles.title}>{title}</span>
          <span className={styles.subtitle}>
            {followUp
              ? t(
                  "dispatchProposal.followUpHint",
                  "原专家将在原对话中继续。本轮单独记录，保留此前结果。",
                )
              : t(
                  "dispatchProposal.subtitle",
                  "确认后按原话和所选选项执行。若要更改范围，请重新生成草案。",
                )}
          </span>
        </div>
      </div>

      <div className={styles.section}>
        <span className={styles.sectionLabel}>
          {followUp
            ? t("dispatchProposal.followUpRequest", "本轮补充")
            : t("dispatchProposal.brief", "任务摘要")}
        </span>
        <div className={styles.bodyText}>{request}</div>
        {followUp ? (
          <>
            {Boolean(proposal.experts?.length) && (
              <span className={styles.title}>
                {t("dispatchProposal.originalExpert", "原专家")} ·{" "}
                {proposal.experts?.map(({ name }) => name).join(", ")}
              </span>
            )}
            <details>
              <summary>
                {t("dispatchProposal.followUpDetails", "查看原话与任务详情")}
              </summary>
              <div className={styles.section}>
                <div className={styles.bodyText}>{proposal.original_text}</div>
                {details}
              </div>
            </details>
          </>
        ) : (
          <>
            {details}
            {proposal.original_text && (
              <details>
                <summary>{t("dispatchProposal.original", "查看原话")}</summary>
                <div className={styles.bodyText}>{proposal.original_text}</div>
              </details>
            )}
          </>
        )}
        {proposal.materials && (
          <details>
            <summary>
              {t("dispatchProposal.materials", "查看引用来源和原文")}
            </summary>
            <div className={styles.bodyText}>{proposal.materials}</div>
          </details>
        )}
      </div>

      {items.length > 0 && (
        <div className={styles.section}>
          <span className={styles.sectionLabel}>
            {t("dispatchProposal.workspaces", "挂载工作区")}
          </span>
          <div className={styles.wsList}>
            {items.map((ws, idx) => {
              const id = ws.workspace_id;
              return (
                <div className={styles.wsRow} key={`${ws.alias}-${idx}`}>
                  <div className={styles.wsMain}>
                    <Checkbox
                      checked={Boolean(modes[id])}
                      disabled={disabled}
                      onChange={(e) => {
                        const next = { ...modes };
                        if (e.target.checked) next[id] = "read";
                        else delete next[id];
                        setModes(next);
                      }}
                      aria-label={ws.name || ws.location}
                    />
                    <div className={styles.wsMeta}>
                      <div className={styles.wsNameRow}>
                        <strong>{ws.name || ws.alias}</strong>
                        {items.length > 1 &&
                          ws.alias &&
                          ws.alias !== ws.name && (
                            <span className={styles.wsAlias}>{ws.alias}/</span>
                          )}
                        {statusTag(ws.status, t)}
                      </div>
                      <span
                        className={styles.wsPath}
                        title={ws.location || ws.display_path}
                      >
                        {ws.location || ws.display_path}
                      </span>
                      {ws.warning === "parent_directory" && (
                        <span className={styles.wsWarning}>
                          <AlertTriangle size={12} aria-hidden />
                          {t(
                            "dispatchProposal.parentWarning",
                            "该目录包含多个子仓库。若只需部分仓库，请重新生成草案。",
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                  {ws.status !== "invalid" && (
                    <div
                      className={styles.wsControls}
                      role="radiogroup"
                      aria-label={`${ws.name || ws.alias} ${t(
                        "dispatchProposal.permissions",
                        "权限",
                      )}`}
                    >
                      {(["read", "write"] as const).map((modeVal) => {
                        const active = (modes[id] ?? "read") === modeVal;
                        return (
                          <button
                            key={modeVal}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            disabled={
                              disabled ||
                              !modes[id] ||
                              (modeVal === "write" && ws.mode !== "write")
                            }
                            className={`${styles.modeBtn} ${
                              active
                                ? modeVal === "write"
                                  ? styles.modeBtnActiveWrite
                                  : styles.modeBtnActiveRead
                                : ""
                            }`}
                            onClick={() =>
                              setModes((prev) => ({ ...prev, [id]: modeVal }))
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
                        disabled={disabled}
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
          {!dispatched &&
            (stale
              ? t("dispatchProposal.stale", "草案已失效，请重新生成。")
              : needsAuth
              ? t(
                  "dispatchProposal.authHint",
                  "请先在工作区页面登记目录并单独授权，然后重新生成草案。",
                )
              : items.length > 0
              ? t(
                  "dispatchProposal.readyHint",
                  "请逐项确认工作区。默认只读，选择可写将允许回写。",
                )
              : null)}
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
            {followUp
              ? t("dispatchProposal.followUpAccepted", "续聊已受理")
              : t("dispatchProposal.dispatched", "已受理")}
          </Tag>
        ) : (
          <Button
            type="primary"
            size="small"
            icon={<Send size={14} />}
            loading={submitting}
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
          >
            {action}
          </Button>
        )}
      </div>
    </section>
  );
}
