import { Alert, Button, Input, Modal, Tabs } from "antd";
import { CheckCircle2, Lock, Play, RotateCcw, ShieldAlert } from "lucide-react";
import type {
  SopArtifact,
  SopNode,
  SopNodeReceipt,
  SopNodeRuntimeState,
  SopOverrideTarget,
  SopSignoffVersions,
  SopSubDecision,
  TaskSopRun,
} from "../../../../api/modules/octopBot/sop";
import { useServerTimezone } from "../../../../hooks/useServerTimezone";
import { formatServerClock } from "../../../../utils/formatMessageTime";
import styles from "../../AiTeamWorkspace.module.less";
import {
  SopRoleSelect,
  type SopRole,
  type SopRoleOption,
} from "./SopRoleSelect";
import { SopHumanDecision } from "./SopHumanDecision";
import { SOP_NODE_KIND_META } from "./sopCanvasGeometry";

export interface TaskSopEvidencePanelProps {
  run: TaskSopRun;
  node: SopNode | null;
  nodeState?: SopNodeRuntimeState;
  subDecision?: SopSubDecision;
  nodeReceipts: SopNodeReceipt[];
  nodeArtifacts: SopArtifact[];
  rightTab: "evidence" | "audit";
  isSignedOff: boolean;
  isTaskOwner: boolean;
  isTaskApprover: boolean;
  busyAction: string | null;
  roleOptions: SopRoleOption[];
  overrideOpen: boolean;
  overrideReason: string;
  expertModalOpen: boolean;
  selectedRole: SopRole;
  previewArtifact: SopArtifact | null;
  onChangeRightTab: (tab: "evidence" | "audit") => void;
  onTriggerRework: (edgeId: string) => void;
  onOpenOverride: (nodeId: string, target: SopOverrideTarget) => void;
  onCloseOverride: () => void;
  onChangeOverrideReason: (val: string) => void;
  onSubmitOverride: () => void;
  taskGoal?: string;
  note: string;
  onChangeNote: (note: string) => void;
  onSubmitDecision: (opt: string, note: string) => void;
  onExecuteNode: () => void;
  onRerunFromNode: () => void;
  onOpenExpertModal: () => void;
  onCloseExpertModal: () => void;
  onChangeSelectedRole: (val: SopRole) => void;
  onSubmitAssignExpert: () => void;
  onOpenArtifact: (art: SopArtifact) => void;
  onCloseArtifact: () => void;
  onCaptureToSop: () => void;
  onSignoff: (versions: SopSignoffVersions) => void;
}

export function TaskSopEvidencePanel({
  run,
  node,
  nodeState,
  subDecision,
  nodeReceipts,
  nodeArtifacts,
  rightTab,
  isSignedOff,
  isTaskOwner,
  isTaskApprover,
  busyAction,
  roleOptions,
  overrideOpen,
  overrideReason,
  expertModalOpen,
  selectedRole,
  previewArtifact,
  onChangeRightTab,
  onTriggerRework,
  onOpenOverride,
  onCloseOverride,
  onChangeOverrideReason,
  onSubmitOverride,
  taskGoal,
  note,
  onChangeNote,
  onSubmitDecision,
  onExecuteNode,
  onRerunFromNode,
  onOpenExpertModal,
  onCloseExpertModal,
  onChangeSelectedRole,
  onSubmitAssignExpert,
  onOpenArtifact,
  onCloseArtifact,
  onCaptureToSop,
  onSignoff,
}: TaskSopEvidencePanelProps) {
  const timeZone = useServerTimezone();
  const running = Object.values(run.node_states).some(
    (state) => state.status === "running",
  );
  const reworkEdges = run.graph.edges.filter(
    (edge) => edge.from === node?.id && edge.type === "rework",
  );
  const availableReworkEdges = reworkEdges.filter(
    (edge) =>
      (run.rework_counts[edge.id] ?? 0) <
      (edge.max_traversals ?? run.max_rework_cycles),
  );
  const latestReceipt =
    node?.kind === "human"
      ? nodeReceipts.find(
          (item) => item.receipt_id === nodeState?.last_receipt_id,
        )
      : nodeReceipts[nodeReceipts.length - 1];
  const currentReceipt =
    latestReceipt?.receipt_id === nodeState?.last_receipt_id &&
    latestReceipt?.deliverable_version === run.deliverable_version
      ? latestReceipt
      : undefined;
  const missingCurrentEvidence =
    node &&
    !currentReceipt &&
    run.signoff_gate.blocking_node_ids.includes(node.id);
  const completed =
    nodeState?.status === "done" || nodeState?.status === "overridden";
  const recheck =
    completed &&
    missingCurrentEvidence &&
    (node.kind === "check" || node.kind === "preview");
  const nodeKindMeta = node
    ? SOP_NODE_KIND_META[node.kind] ?? SOP_NODE_KIND_META.agent
    : SOP_NODE_KIND_META.agent;

  return (
    <>
      <aside className={styles.sopRuntimePanel}>
        <Tabs
          size="small"
          activeKey={rightTab}
          onChange={(k) => onChangeRightTab(k as "evidence" | "audit")}
          items={[
            { key: "evidence", label: "节点凭据与控制" },
            { key: "audit", label: `操作留痕 (${run.transitions.length})` },
          ]}
        />

        {rightTab === "evidence" && node ? (
          <>
            <Alert
              type={
                nodeState?.status === "failed"
                  ? "error"
                  : nodeState?.status === "done"
                  ? "success"
                  : nodeState?.status === "overridden" ||
                    nodeState?.status === "waiting"
                  ? "warning"
                  : "info"
              }
              showIcon
              message={`${nodeKindMeta.label} · ${node.name}`}
              description={
                <div>
                  <div>{nodeState?.summary || node.rule}</div>
                  {nodeState?.override_reason && (
                    <div style={{ marginTop: 4, fontWeight: 600 }}>
                      例外放行留痕（{nodeState.override_by_name || "负责人"}）：
                      {nodeState.override_reason}
                    </div>
                  )}
                </div>
              }
            />

            {!isSignedOff && !running && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {nodeState?.status === "failed" && (
                  <>
                    {availableReworkEdges.map((edge) => (
                      <Button
                        key={edge.id}
                        disabled={!!busyAction}
                        size="small"
                        type="primary"
                        icon={<RotateCcw size={12} />}
                        loading={busyAction === `rework:${edge.id}`}
                        onClick={() => onTriggerRework(edge.id)}
                      >
                        {reworkEdges.length === 1
                          ? "沿回退线打回修复并复验"
                          : `打回「${
                              run.graph.nodes.find((n) => n.id === edge.to)
                                ?.name ?? edge.to
                            }」并复验（${edge.label || edge.id}）`}
                      </Button>
                    ))}
                    {isTaskOwner && currentReceipt && (
                      <Button
                        size="small"
                        danger
                        icon={<ShieldAlert size={12} />}
                        disabled={!!busyAction}
                        onClick={() =>
                          onOpenOverride(node.id, {
                            expected_receipt_id: currentReceipt.receipt_id,
                            expected_deliverable_version:
                              run.deliverable_version,
                            expected_run_rev: run.run_rev,
                          })
                        }
                      >
                        写理由例外放行
                      </Button>
                    )}
                  </>
                )}

                {(subDecision ||
                  (node.kind === "human" &&
                    nodeState?.status === "waiting" &&
                    node.id !== run.signoff_node_id)) && (
                  <SopHumanDecision
                    key={subDecision?.node_id ?? node.id}
                    run={run}
                    subDecision={subDecision}
                    isTaskApprover={isTaskApprover}
                    taskGoal={taskGoal}
                    note={note}
                    onChangeNote={onChangeNote}
                    node={node}
                    busyAction={busyAction}
                    onSubmitDecision={onSubmitDecision}
                  />
                )}

                {!subDecision &&
                  node.kind !== "human" &&
                  (nodeState?.status === "waiting" || recheck) && (
                    <Button
                      size="small"
                      type="primary"
                      icon={<Play size={12} />}
                      disabled={!!busyAction}
                      loading={busyAction === "exec"}
                      onClick={onExecuteNode}
                    >
                      {recheck ? "复验当前版本" : "执行此节点"}
                    </Button>
                  )}

                {((completed && !recheck) ||
                  nodeState?.status === "failed") && (
                  <Button
                    size="small"
                    disabled={!!busyAction}
                    loading={busyAction === "rerun"}
                    onClick={onRerunFromNode}
                  >
                    从此节点重跑
                  </Button>
                )}

                {node.kind === "agent" && (
                  <Button
                    size="small"
                    disabled={!!busyAction}
                    onClick={onOpenExpertModal}
                  >
                    调整专家
                  </Button>
                )}
              </div>
            )}

            {nodeState?.sub_run_summary?.nodes && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
                  子流程展开执行状态（{nodeState.sub_run_summary.sop_name}）
                </div>
                <table className={styles.sopCheckTable}>
                  <thead>
                    <tr>
                      <th>子节点</th>
                      <th>状态</th>
                      <th>退出码</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nodeState.sub_run_summary.nodes.map((sn) => (
                      <tr key={sn.id}>
                        <td>{sn.name}</td>
                        <td>{sn.status}</td>
                        <td>
                          {typeof sn.exit_code === "number"
                            ? `exit ${sn.exit_code}`
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {latestReceipt && missingCurrentEvidence && (
              <Alert
                type="warning"
                showIcon
                message="以下为历史凭据，不能用于本次签收。"
              />
            )}

            {latestReceipt && latestReceipt.checks.length > 0 && (
              <div>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    marginBottom: 6,
                    display: "flex",
                    justifyContent: "space-between",
                  }}
                >
                  <span>
                    程序校验明细（第 {latestReceipt.attempt} 轮 · exit{" "}
                    {latestReceipt.exit_code ?? "—"}）
                  </span>
                  <span>
                    {latestReceipt.checks.filter((c) => c.pass).length}/
                    {latestReceipt.checks.length} 通过
                  </span>
                </div>
                <table className={styles.sopCheckTable}>
                  <thead>
                    <tr>
                      <th>检查项</th>
                      <th>预期</th>
                      <th>实测</th>
                    </tr>
                  </thead>
                  <tbody>
                    {latestReceipt.checks.map((c, idx) => (
                      <tr key={`${c.item}-${idx}`}>
                        <td>{c.item}</td>
                        <td>{c.expect}</td>
                        <td
                          style={{
                            color: c.pass
                              ? "var(--accent-green)"
                              : "var(--accent-red)",
                            fontWeight: 600,
                          }}
                        >
                          {c.actual}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {latestReceipt &&
              (latestReceipt.artifact_content ||
                latestReceipt.stdout_excerpt ||
                latestReceipt.stderr_excerpt) && (
                <div>
                  <div
                    style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}
                  >
                    {latestReceipt.artifact_title || "真实执行凭据"}
                    {nodeReceipts.length > 1
                      ? `（共保留 ${nodeReceipts.length} 轮凭据）`
                      : ""}
                  </div>
                  <pre className={styles.sopArtifactCode}>
                    {latestReceipt.artifact_content ||
                      [
                        latestReceipt.stdout_excerpt,
                        latestReceipt.stderr_excerpt,
                      ]
                        .filter(Boolean)
                        .join("\n")}
                  </pre>
                </div>
              )}

            {nodeArtifacts.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>
                  交付预览与产物 ({nodeArtifacts.length})
                </div>
                {nodeArtifacts.map((art) => (
                  <Button
                    key={art.artifact_id}
                    size="small"
                    onClick={() => onOpenArtifact(art)}
                  >
                    {art.artifact_id === nodeState?.artifact_id
                      ? "查看产物"
                      : "查看历史产物"}
                    ：{art.title} ({art.size_bytes} B)
                  </Button>
                ))}
              </div>
            )}

            <div className={styles.sopSignoffBox}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                }}
              >
                {run.signoff_gate.allowed || isSignedOff ? (
                  <CheckCircle2 size={14} color="var(--accent-green)" />
                ) : (
                  <Lock size={14} color="var(--accent-red)" />
                )}
                <span>{run.signoff_gate.reason}</span>
              </div>
              {isSignedOff ? (
                <Button
                  type="primary"
                  loading={busyAction === "capture"}
                  onClick={onCaptureToSop}
                >
                  沉淀到画布流程库
                </Button>
              ) : (
                <Button
                  type="primary"
                  disabled={
                    !!busyAction || !run.signoff_gate.allowed || !isTaskApprover
                  }
                  loading={busyAction === "signoff"}
                  onClick={() =>
                    onSignoff({
                      expected_deliverable_version: run.deliverable_version,
                      expected_run_rev: run.run_rev,
                    })
                  }
                >
                  {isTaskApprover ? "确认签收 SOP 任务" : "仅验收人可签收"}
                </Button>
              )}
            </div>
          </>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {run.transitions
              .slice()
              .reverse()
              .map((tr) => (
                <div
                  key={tr.transition_id}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    background: "var(--bg-surface-2)",
                    border: "1px solid var(--border-subtle)",
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <strong>{tr.actor_name}</strong>
                    <span style={{ color: "var(--text-muted)" }}>
                      {formatServerClock(tr.created_at, timeZone)}
                    </span>
                  </div>
                  <div>
                    [{tr.action}]{" "}
                    {tr.reason ||
                      `${tr.from_node_id || ""} → ${tr.to_node_id || ""}`}
                  </div>
                </div>
              ))}
          </div>
        )}
      </aside>

      <Modal
        open={overrideOpen}
        title="负责人例外放行（保留原失败凭据并留痕）"
        okText="确认例外放行"
        cancelText="取消"
        onOk={onSubmitOverride}
        onCancel={onCloseOverride}
      >
        <p style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
          系统会完整保留该节点原本的非零退出码凭据，同时记录你的放行理由与操作时间。
        </p>
        <Input.TextArea
          rows={3}
          value={overrideReason}
          placeholder="请输入至少 4 字的具体放行理由"
          onChange={(e) => onChangeOverrideReason(e.target.value)}
        />
      </Modal>

      <Modal
        open={expertModalOpen}
        title="临时调整节点专家"
        okText="确认调整"
        cancelText="取消"
        onOk={onSubmitAssignExpert}
        onCancel={onCloseExpertModal}
      >
        <SopRoleSelect
          kind="agent"
          roleOptions={roleOptions}
          value={selectedRole}
          onChange={onChangeSelectedRole}
        />
      </Modal>

      <Modal
        open={Boolean(previewArtifact)}
        title={previewArtifact?.title || "产物预览"}
        footer={null}
        width={760}
        onCancel={onCloseArtifact}
      >
        {previewArtifact && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
              SHA-256: {previewArtifact.sha256.slice(0, 16)}… ·{" "}
              {previewArtifact.mime_type} · {previewArtifact.size_bytes} B
            </div>
            {previewArtifact.mime_type.includes("html") ? (
              <iframe
                title={previewArtifact.title}
                sandbox=""
                srcDoc={previewArtifact.content_text || ""}
                style={{
                  width: "100%",
                  height: 420,
                  border: "1px solid var(--border-default)",
                  borderRadius: 8,
                  background: "var(--bg-surface)",
                }}
              />
            ) : (
              <pre className={styles.sopArtifactCode}>
                {previewArtifact.content_text || ""}
              </pre>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
