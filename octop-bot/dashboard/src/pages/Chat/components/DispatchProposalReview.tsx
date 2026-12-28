import { useState } from "react";
import { Button, Input } from "antd";
import { MAX_PRIVATE_TEXT } from "../utils/coordinationCommands";
import { useTranslation } from "react-i18next";
import type { useProposalReview } from "../hooks/useProposalReview";
import styles from "./DispatchProposalCard.module.less";

type Review = ReturnType<typeof useProposalReview>;

function Editor({
  review,
  answers,
}: {
  review: Review;
  answers: Record<string, string>;
}) {
  const { t } = useTranslation();
  const { proposal, result, busy } = review;
  const [instruction, setInstruction] = useState(result?.instruction ?? "");
  const [assistant, setAssistant] = useState("");
  const [choices, setChoices] = useState(answers);
  const valid =
    Boolean(instruction.trim()) &&
    Object.values(choices).every((v) => v.trim());
  const changed =
    instruction !== result?.instruction ||
    assistant.trim() ||
    proposal.questions.some((q) => choices[q.id].trim() !== q.default);
  return (
    <div className={styles.editor}>
      <span className={styles.hint}>
        {proposal.workspaces.length
          ? t(
              "dispatchProposal.editHint",
              "更新后原草案失效。请核对执行专家和材料，重新选择工作区权限，再确认执行。",
            )
          : t(
              "dispatchProposal.editNoMounts",
              "更新后原草案失效。请核对新要求、执行专家和材料，再确认执行。",
            )}
      </span>
      <label>
        {t("dispatchProposal.editRequest", "修改或补充要求")}
        <Input.TextArea
          autoFocus
          disabled={busy}
          value={instruction}
          rows={4}
          maxLength={MAX_PRIVATE_TEXT}
          onChange={(e) => setInstruction(e.target.value)}
        />
      </label>
      {proposal.action === "create" && (
        <label>
          {t("dispatchProposal.editExpert", "改派给")}
          <Input
            disabled={busy}
            value={assistant}
            maxLength={256}
            placeholder={t(
              "dispatchProposal.expertPlaceholder",
              "填写一位专家的完整名称或 ID，留空保留原分工",
            )}
            onChange={(e) => setAssistant(e.target.value)}
          />
        </label>
      )}
      {proposal.questions.map((q) => (
        <label key={q.id}>
          {q.label}
          <Input
            disabled={busy}
            value={choices[q.id]}
            maxLength={200}
            onChange={(e) => setChoices({ ...choices, [q.id]: e.target.value })}
          />
        </label>
      ))}
      <div className={styles.footer}>
        <Button
          size="small"
          disabled={busy}
          onClick={() =>
            review.error ? void review.load() : review.setEditing(false)
          }
        >
          {t("dispatchProposal.discard", "放弃修改")}
        </Button>
        <Button
          size="small"
          type="primary"
          disabled={busy || !valid || !changed}
          onClick={() =>
            void review.change({
              action: "revise",
              instruction,
              assistant: assistant.trim(),
              answers: choices,
            })
          }
        >
          {t("dispatchProposal.update", "更新草案")}
        </Button>
      </div>
    </div>
  );
}

export function ReviewControls({
  review,
  answers,
  submitting,
}: {
  review: Review;
  answers: Record<string, string>;
  submitting: boolean;
}) {
  const { t } = useTranslation();
  if (!review.visible) return null;
  const { busy, editing, error, result } = review;
  const disabled = busy || submitting || !result;
  return (
    <>
      {editing && <Editor review={review} answers={answers} />}
      {error && (
        <div className={styles.reviewError} role="alert">
          {error === "assistant_required"
            ? t(
                "dispatchProposal.needTarget",
                "改派时请单独填写专家名称或 ID。续聊如需换人，请在当前对话中重新提出要求。",
              )
            : error === "expert_unavailable"
            ? t(
                "dispatchProposal.targetUnavailable",
                "找不到唯一可用的专家，请核对名称或 ID。",
              )
            : error === "invalid_public_source"
            ? t(
                "dispatchProposal.invalidSource",
                "请保留已选公开资料的原始链接，或在当前对话中重新提出要求。",
              )
            : error === "context_budget"
            ? t(
                "dispatchProposal.reviewBudget",
                "内容过长，请缩短要求或引用的材料。",
              )
            : error === "unknown"
            ? t("dispatchProposal.reviewFailed", "未能确认草案状态，请重试。")
            : t(
                "dispatchProposal.reviewConflict",
                "草案已变更或失效。请重新读取，或在当前对话中重新提出要求。",
              )}
          <Button
            size="small"
            disabled={busy}
            onClick={() => void review.load()}
          >
            {t("dispatchProposal.reviewRetry", "重新读取草案")}
          </Button>
        </div>
      )}
      {!editing && (
        <Button
          size="small"
          disabled={disabled || !!error}
          onClick={() => review.setEditing(true)}
        >
          {t("dispatchProposal.edit", "修改或补充")}
        </Button>
      )}
      <Button
        size="small"
        disabled={disabled}
        onClick={() => void review.change({ action: "stop" })}
      >
        {t("dispatchProposal.stop", "先不执行")}
      </Button>
    </>
  );
}
