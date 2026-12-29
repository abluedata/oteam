import { useMemo, useState } from "react";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useProposalReview } from "../hooks/useProposalReview";
import { ReviewControls } from "./DispatchProposalReview";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  FolderGit2,
  Send,
} from "lucide-react";
import { Button, Tag } from "antd";
import { confirmationLabel } from "../utils/dispatchOutcome";
import { useTranslation } from "react-i18next";
import type { DispatchProposalConfirmPayload } from "../../../api/modules/organizationMessages";
export type { DispatchProposalConfirmPayload } from "../../../api/modules/organizationMessages";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import {
  jumpToMessageAnchor,
  parseMaterialCitations,
} from "../utils/dispatchProposalCitations";
import type {
  DispatchProposal,
  WorkspaceMountMode,
} from "../utils/dispatchProposal";
import { taskAccess } from "../utils/dispatchProposal";
import { DispatchWorkspaceAccess } from "./DispatchWorkspaceAccess";
import styles from "./DispatchProposalCard.module.less";

interface DispatchProposalCardProps {
  proposal: DispatchProposal;
  sourceId?: string | null;
  onConfirm?: (payload: DispatchProposalConfirmPayload) => Promise<boolean>;
}

export default function DispatchProposalCard(props: DispatchProposalCardProps) {
  const { sourceId, proposal } = props;
  const owner = useCurrentUser()?.id;
  return (
    <ReviewCard
      key={JSON.stringify([
        owner,
        sourceId,
        proposal.proposal_id,
        proposal.version,
      ])}
      {...props}
    />
  );
}

function ReviewCard({
  proposal,
  sourceId,
  onConfirm,
}: DispatchProposalCardProps) {
  const review = useProposalReview(proposal, onConfirm && sourceId);
  return (
    <CardBody
      key={review.proposal.proposal_id}
      review={review}
      onConfirm={onConfirm}
    />
  );
}

function CardBody({
  review,
  onConfirm,
}: {
  review: ReturnType<typeof useProposalReview>;
  onConfirm: DispatchProposalCardProps["onConfirm"];
}) {
  const { proposal, dispatched, fromSession, stale } = review;
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const items = proposal.workspaces;
  const followUp = proposal.action === "reopen";
  const [modes, setModes] = useState<Record<string, WorkspaceMountMode>>({});
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(proposal.questions.map((q) => [q.id, q.default])),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [collapsed, setCollapsed] = useState(dispatched || fromSession);

  const taskIds = items.filter(taskAccess).map((ws) => ws.workspace_id);
  const needsAuth = items.some(
    (ws) =>
      !ws.workspace_id ||
      !ws.exists ||
      (ws.status !== "authorized" && !taskAccess(ws)),
  );
  const disabled =
    review.locked ||
    !onConfirm ||
    submitting ||
    dispatched ||
    stale ||
    needsAuth;
  const canConfirm = !disabled && items.every((ws) => modes[ws.workspace_id]);
  const action = confirmationLabel(proposal, t);

  const citations = useMemo(
    () => parseMaterialCitations(proposal.materials, timezone),
    [proposal.materials, timezone],
  );

  const originLabel = t("dispatchProposal.origin", "原任务");
  const preview = (text: string) =>
    proposal.task_id ? text.split(proposal.task_id).join(originLabel) : text;
  const title = followUp
    ? preview(proposal.task_title?.trim() || originLabel)
    : proposal.title;
  const request = followUp ? preview(proposal.summary) : proposal.summary;

  const details = (
    <div className={styles.metaRow}>
      {proposal.task_id && (
        <span className={styles.metaPill}>
          {followUp ? originLabel : t("dispatchProposal.task", "关联任务")} ·{" "}
          {proposal.task_title} ({proposal.task_id})
        </span>
      )}
      {proposal.question_text && (
        <span className={styles.metaPill}>{proposal.question_text}</span>
      )}
      {Boolean(proposal.experts?.length) && (
        <span className={styles.metaPill}>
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
      {(proposal.runner || items.length > 0) && (
        <span className={styles.metaPill}>
          {t("dispatchProposal.runner", "执行引擎")} ·{" "}
          {proposal.runner ||
            t("dispatchProposal.defaultRunner", "全局默认模型")}
        </span>
      )}
      {proposal.text_filename && (
        <span className={styles.metaPill}>{proposal.text_filename}</span>
      )}
      {proposal.image_count && (
        <span className={styles.metaPill}>
          {t("dispatchProposal.images", "本轮图片")} · {proposal.image_count}
        </span>
      )}
      {Boolean(proposal.public_sources?.length) && (
        <span className={styles.metaPill}>
          {t("dispatchProposal.publicSources", "公开资料只读查询")} ·{" "}
          {proposal.public_sources?.join(" · ")}
        </span>
      )}
    </div>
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
        ...(taskIds.length ? { task_workspace_ids: taskIds } : {}),
        answers,
      });
      if (ok) {
        review.record();
        setCollapsed(true);
      } else await review.load();
    } catch {
      setError(t("chat.publishTask.coordinationUnconfirmed"));
      await review.load();
    } finally {
      setSubmitting(false);
    }
  }

  if (review.stopped) {
    return (
      <section className={styles.card} data-stale="true" role="status">
        <span className={styles.title}>{title}</span>
        <span className={styles.subtitle}>
          {t("dispatchProposal.stopped", "已取消本次草案")}
        </span>
      </section>
    );
  }

  if (collapsed) {
    return (
      <section
        className={styles.card}
        data-stale={stale ? "true" : undefined}
        style={{ padding: "9px 14px" }}
        data-testid={`dispatch-proposal-card-${proposal.proposal_id}`}
        aria-label={t("dispatchProposal.title", "派活确认草案")}
      >
        <button
          type="button"
          className={styles.compactBar}
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
        >
          {dispatched ? (
            <CheckCircle2
              size={15}
              style={{
                color: "var(--fn-color-success, #16a34a)",
                flexShrink: 0,
              }}
            />
          ) : (
            <Clock
              size={15}
              style={{ color: "var(--fn-text-tertiary)", flexShrink: 0 }}
            />
          )}
          <span className={styles.compactTitle} title={title}>
            {title}
          </span>
          {dispatched ? (
            <Tag color="success" style={{ margin: 0, borderRadius: 999 }}>
              {followUp
                ? t("dispatchProposal.followUpAccepted", "续聊已受理")
                : t("dispatchProposal.dispatched", "已受理")}
            </Tag>
          ) : stale ? (
            <Tag style={{ margin: 0, borderRadius: 999 }}>
              {t("dispatchProposal.closed", "已结束")}
            </Tag>
          ) : null}
          <ChevronDown size={14} style={{ flexShrink: 0, opacity: 0.65 }} />
        </button>
      </section>
    );
  }

  return (
    <section
      className={styles.card}
      data-stale={stale ? "true" : undefined}
      data-testid={`dispatch-proposal-card-${proposal.proposal_id}`}
      aria-label={t("dispatchProposal.title", "派活确认草案")}
    >
      <div className={styles.header}>
        <span className={styles.icon} aria-hidden>
          <FolderGit2 size={16} />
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
                  "确认后按当前草案执行。修改后需要重新确认。",
                )}
          </span>
        </div>
        {(dispatched || stale) && (
          <button
            type="button"
            className={styles.foldBtn}
            aria-label={t("common.close", "收起")}
            onClick={() => setCollapsed(true)}
          >
            <ChevronUp size={15} />
          </button>
        )}
      </div>

      <div className={styles.section}>
        <span className={styles.sectionLabel}>
          {review.revised
            ? t("dispatchProposal.revision", "更新后的要求")
            : followUp
            ? t("dispatchProposal.followUpRequest", "本轮补充")
            : t("dispatchProposal.brief", "任务摘要")}
        </span>
        <div className={styles.briefBox}>{request}</div>
        {followUp ? (
          <>
            {Boolean(proposal.experts?.length) && (
              <div className={styles.metaRow}>
                <span className={styles.metaPill}>
                  {t("dispatchProposal.originalExpert", "原专家")} ·{" "}
                  {proposal.experts?.map(({ name }) => name).join(", ")}
                </span>
              </div>
            )}
            <details className={styles.disclosure}>
              <summary className={styles.disclosureSummary}>
                <ChevronRight
                  size={13}
                  className={styles.disclosureChevron}
                  aria-hidden
                />
                <span>
                  {t("dispatchProposal.followUpDetails", "查看原话与任务详情")}
                </span>
              </summary>
              <div className={styles.section} style={{ marginTop: 6 }}>
                <div className={styles.quoteBlock}>
                  {proposal.original_text}
                </div>
                {details}
              </div>
            </details>
          </>
        ) : (
          <>
            {details}
            {proposal.original_text && (
              <details className={styles.disclosure}>
                <summary className={styles.disclosureSummary}>
                  <ChevronRight
                    size={13}
                    className={styles.disclosureChevron}
                    aria-hidden
                  />
                  <span>{t("dispatchProposal.original", "查看原话")}</span>
                </summary>
                <div className={styles.quoteBlock}>
                  {proposal.original_text}
                </div>
              </details>
            )}
          </>
        )}
        {citations.length > 0 && (
          <details className={styles.disclosure}>
            <summary className={styles.disclosureSummary}>
              <ChevronRight
                size={13}
                className={styles.disclosureChevron}
                aria-hidden
              />
              <span>
                {t("dispatchProposal.materials", "查看引用来源和原文")}
              </span>
            </summary>
            <div className={styles.citationList}>
              {citations.map((item, idx) => (
                <div
                  key={`${item.id}-${idx}`}
                  className={styles.citationItem}
                  data-source-message-id={item.id || undefined}
                >
                  <div className={styles.citationMeta}>
                    <span>
                      {item.id.startsWith("result:")
                        ? t("dispatchProposal.taskResult", "任务交付结果")
                        : item.id.startsWith("file:")
                        ? t("dispatchProposal.originalFile", "原始 TXT 附件")
                        : t("dispatchProposal.messageReference", "引用")}{" "}
                      {idx + 1}
                      {item.timeLabel ? ` · ${item.timeLabel}` : ""}
                    </span>
                    {item.id && !/^(result|file):/.test(item.id) && (
                      <button
                        type="button"
                        className={styles.citationJump}
                        onClick={() => jumpToMessageAnchor(item.id)}
                      >
                        {t("dispatchProposal.locateOriginal", "定位原消息")}
                      </button>
                    )}
                  </div>
                  <div>{item.body}</div>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>

      <DispatchWorkspaceAccess
        items={items}
        disabled={disabled}
        modes={modes}
        setModes={setModes}
      />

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
                        {active ? `✓ ${opt}` : opt}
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

      <div
        className={styles.footer}
        data-workspaces={items.length > 0 || undefined}
      >
        <span className={styles.hint}>
          {!dispatched &&
            (stale
              ? t("dispatchProposal.stale", "草案已失效，请重新生成。")
              : needsAuth && items.every((ws) => ws.exists && ws.workspace_id)
              ? t(
                  "dispatchProposal.legacyHint",
                  "这张旧卡不支持单次授权，请在当前对话中重新生成草案。",
                )
              : needsAuth
              ? t(
                  "dispatchProposal.authHint",
                  "请在「工作区」核对目录并登记缺失的项目，再生成新草案。",
                )
              : taskIds.length
              ? t(
                  "dispatchProposal.taskHint",
                  "逐项勾选，默认只读。执行引擎会收到任务和读取的文件内容。选择可写会把副本中的增删改合并回原目录。",
                )
              : items.length > 0
              ? t(
                  "dispatchProposal.readyHint",
                  "请逐项确认工作区。默认只读，选择可写将允许回写。",
                )
              : null)}
        </span>
        <ReviewControls
          review={review}
          answers={answers}
          submitting={submitting}
        />
        {dispatched ? (
          <Tag
            icon={<CheckCircle2 size={13} />}
            color="success"
            style={{
              margin: 0,
              borderRadius: 999,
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
            className={styles.confirmBtn}
            icon={<Send size={13} />}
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
