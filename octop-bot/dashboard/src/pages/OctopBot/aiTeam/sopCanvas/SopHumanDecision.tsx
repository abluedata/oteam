import { Button, Input } from "antd";
import { useTranslation } from "react-i18next";
import type {
  SopNode,
  SopSubDecision,
  TaskSopRun,
} from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";

interface SopHumanDecisionProps {
  run: TaskSopRun;
  node: SopNode;
  subDecision?: SopSubDecision;
  isTaskApprover: boolean;
  taskGoal?: string;
  note: string;
  busyAction: string | null;
  onChangeNote: (note: string) => void;
  onSubmitDecision: (opt: string, note: string) => void;
}

export function SopHumanDecision({
  run,
  node,
  subDecision,
  isTaskApprover,
  taskGoal,
  note,
  busyAction,
  onChangeNote,
  onSubmitDecision,
}: SopHumanDecisionProps) {
  const { t } = useTranslation();
  const state = subDecision ?? run.node_states[node.id];
  const target = subDecision ?? node;
  const output = state.requires_output;
  const signoff = subDecision?.is_signoff;
  const denied = signoff && !isTaskApprover;
  const options = signoff
    ? ["签收"]
    : target.decision_options?.length
    ? target.decision_options
    : ["通过"];
  return (
    <>
      {subDecision && (
        <div style={{ width: "100%", overflowWrap: "anywhere" }}>
          <strong>
            {t("aiTeamSop.childStep", "子流程 · {{name}}", {
              name: target.name,
            })}
          </strong>
          {target.rule && <div>{target.rule}</div>}
        </div>
      )}
      {output && taskGoal && (
        <div style={{ width: "100%", overflowWrap: "anywhere" }}>
          <strong>任务目标</strong>
          <div style={{ whiteSpace: "pre-wrap" }}>{taskGoal}</div>
        </div>
      )}
      {state.input_node_ids?.map((id) => {
        const source = run.graph.nodes.find((item) => item.id === id);
        const receiptId = run.node_states[id]?.last_receipt_id;
        const receipts = run.receipts_by_node[id];
        const receipt = subDecision
          ? receipts?.at(-1)
          : receipts?.find((item) => item.receipt_id === receiptId);
        if (!receipt?.artifact_content) return null;
        return (
          <div key={id} style={{ width: "100%" }}>
            <strong>
              {source?.name ||
                receipt.artifact_title ||
                t("aiTeamSop.reviewInput", "待审核产出")}
            </strong>
            <pre className={styles.sopArtifactCode}>
              {receipt.artifact_content}
            </pre>
          </div>
        );
      })}
      {output && <strong>{target.name}（必填）</strong>}
      <Input.TextArea
        required={output}
        aria-label={output ? target.name : "人工产出或说明"}
        placeholder={
          output
            ? "填写本节点的产出，提交后交给下一节点"
            : "填写产出或说明，提交后交给后续节点（可选）"
        }
        rows={output ? 6 : 3}
        value={note}
        disabled={!!busyAction || denied}
        onChange={(event) => onChangeNote(event.target.value)}
      />
      {options.map((opt, idx) => (
        <Button
          key={opt}
          size={output ? "middle" : "small"}
          type={idx === 0 ? "primary" : "default"}
          loading={busyAction === `decision:${opt}`}
          disabled={!!busyAction || denied || (output && !note.trim())}
          onClick={() => onSubmitDecision(opt, note.trim())}
        >
          {denied
            ? t("aiTeamSop.approverOnly", "仅任务验收人可签收子流程")
            : signoff
            ? t("aiTeamSop.signoffChild", "确认签收子流程")
            : output
            ? "提交产出"
            : opt}
        </Button>
      ))}
    </>
  );
}
