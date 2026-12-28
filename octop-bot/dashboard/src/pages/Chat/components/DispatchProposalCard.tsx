import { useMemo, useState } from "react";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useProposalReview } from "../hooks/useProposalReview";
import { ReviewControls } from "./DispatchProposalReview";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  FolderGit2,
  Send,
} from "lucide-react";
import { Button, Checkbox, Tag } from "antd";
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
  DispatchProposalWorkspace,
  WorkspaceMountMode,
} from "../utils/dispatchProposal";
import styles from "./DispatchProposalCard.module.less";

interface DispatchProposalCardProps {
  proposal: DispatchProposal;
  sourceId?: string | null;
  onConfirm?: (payload: DispatchProposalConfirmPayload) => Promise<boolean>;
}

function statusTag(
  status: DispatchProposalWorkspace["status"],
  t: ReturnType<typeof useTranslation>["t"],
) {
  const [color, label] = {
    authorized: ["green", t("dispatchProposal.authorized", "已授权")],
    needs_grant: ["gold", t("dispatchProposal.needsGrant", "待授权")],
    unregistered: ["blue", t("dispatchProposal.unregistered", "待登记并授权")],
    invalid: ["red", t("dispatchProposal.invalid", "目录无效")],
  }[status];
  return (
    <Tag color={color} style={{ margin: 0, borderRadius: 999, fontSize: 11 }}>
      {label}
    </Tag>
  );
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

  const needsAuth = items.some((ws) => ws.status !== "authorized");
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
      {proposal.runner && (
        <span className={styles.metaPill}>
          {t("dispatchProposal.runner", "执行引擎")} · {proposal.runner}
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
        <span>{t("dispatchProposal.stopped", "已取消本次草案")}</span>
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

      {items.length > 0 && (
        <div className={styles.section}>
          <span className={styles.sectionLabel}>
            {t("dispatchProposal.workspaces", "挂载工作区")}
          </span>
          <div className={styles.wsList}>
            {items.map((ws, idx) => {
              const id = ws.workspace_id;
              const checked = Boolean(modes[id]);
              return (
                <div
                  className={styles.wsRow}
                  data-checked={checked ? "true" : undefined}
                  key={`${ws.alias}-${idx}`}
                >
                  <div className={styles.wsMain}>
                    <Checkbox
                      checked={checked}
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
