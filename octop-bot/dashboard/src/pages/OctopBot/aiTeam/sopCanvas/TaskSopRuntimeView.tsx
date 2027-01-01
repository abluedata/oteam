import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "antd";
import { GitBranch, Sparkles } from "lucide-react";
import {
  aiTeamSopApi,
  type SopArtifact,
  type SopOverrideTarget,
  type SopSignoffVersions,
  type SopTemplate,
  type TaskSopRun,
} from "../../../../api/modules/octopBot/sop";
import type { ToastFn } from "../../modals/modalHelpers";
import styles from "../../AiTeamWorkspace.module.less";
import { runtimeStatusMeta } from "./SopCanvasNodeCard";
import type { SopRole, SopRoleOption } from "./SopRoleSelect";
import { SopFlowCanvas } from "./SopFlowCanvas";
import { computeAutoLayout, SOP_NODE_KIND_META } from "./sopCanvasGeometry";
import { TaskSopEvidencePanel } from "./TaskSopEvidencePanel";

export interface TaskSopRuntimeViewProps {
  groupId: string;
  taskTitle: string;
  taskGoal?: string;
  decisionDrafts: Record<string, string>;
  onChangeDecisionDraft: (key: string, note: string) => void;
  highRisk?: boolean;
  isTaskOwner: boolean;
  isTaskApprover: boolean;
  activeTeamId: string | null;
  roleOptions: SopRoleOption[];
  run: TaskSopRun;
  onRunUpdated: (run: TaskSopRun) => void;
  onEditTemplate: (sopId: string) => void;
  onCapturedTemplate: (tpl: SopTemplate) => void;
  toast: ToastFn;
}

export function TaskSopRuntimeView({
  groupId,
  taskTitle,
  taskGoal,
  decisionDrafts,
  onChangeDecisionDraft,
  highRisk = false,
  isTaskOwner,
  isTaskApprover,
  activeTeamId,
  roleOptions,
  run,
  onRunUpdated,
  onEditTemplate,
  onCapturedTemplate,
  toast,
}: TaskSopRuntimeViewProps) {
  const [pendingSignoff, setPendingSignoff] =
    useState<SopSignoffVersions | null>(null);
  function signoff(versions: SopSignoffVersions, confirmed = false) {
    setPendingSignoff(null);
    void runAction(
      "signoff",
      () => aiTeamSopApi.signoffRun(groupId, activeTeamId, confirmed, versions),
      "SOP 门禁核验通过，已完成签收",
    );
  }
  const [autoLayout, setAutoLayout] = useState(false);
  const previousActive = useRef(run.active_node_id);
  const [displayMode, setDisplayMode] = useState<"canvas" | "list">("canvas");
  const [selectedNodeId, setSelectedNodeId] = useState<string>(
    run.active_node_id || run.graph.nodes[0]?.id || "",
  );
  const [rightTab, setRightTab] = useState<"evidence" | "audit">("evidence");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [flashingEdgeId, setFlashingEdgeId] = useState<string | null>(null);
  const [pendingOverride, setPendingOverride] = useState<{
    nodeId: string;
    target: SopOverrideTarget;
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [expertModalOpen, setExpertModalOpen] = useState(false);
  const [selectedRole, setSelectedRole] = useState<SopRole>({ role: "" });
  const [previewArtifact, setPreviewArtifact] = useState<SopArtifact | null>(
    null,
  );

  useEffect(() => {
    const previous = previousActive.current;
    previousActive.current = run.active_node_id;
    setSelectedNodeId((selected) =>
      selected === previous && run.active_node_id
        ? run.active_node_id
        : selected,
    );
  }, [run.active_node_id]);

  const node =
    run.graph.nodes.find((n) => n.id === selectedNodeId) ??
    run.graph.nodes[0] ??
    null;
  const nodeState = node ? run.node_states[node.id] : undefined;
  const subDecision =
    nodeState?.status === "waiting" ? nodeState.sub_decisions?.[0] : undefined;
  const draftKey = JSON.stringify([
    groupId,
    run.run_id,
    node?.id,
    nodeState?.attempt,
    subDecision?.node_id,
    subDecision && run.deliverable_version,
  ]);
  const nodeReceipts = node ? run.receipts_by_node[node.id] ?? [] : [];
  const nodeArtifacts = node
    ? run.artifacts.filter((a) => a.node_id === node.id)
    : [];
  const isSignedOff = run.status === "signed_off";

  const runAction = async (
    key: string,
    fn: () => Promise<TaskSopRun>,
    successMsg: string,
  ) => {
    setBusyAction(key);
    try {
      const updated = await fn();
      onRunUpdated(updated);
      if (updated.active_node_id && key !== "assign")
        setSelectedNodeId(updated.active_node_id);
      if (updated.status === "blocked" && key !== "assign") {
        toast(
          updated.node_states[updated.active_node_id ?? ""]?.summary ||
            "流程受阻，请查看节点凭据",
          "error",
        );
      } else {
        toast(successMsg, "success");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerRework = async (edgeId: string) => {
    if (!node) return;
    setFlashingEdgeId(edgeId);
    await runAction(
      `rework:${edgeId}`,
      () =>
        aiTeamSopApi.triggerRework(groupId, node.id, {
          edge_id: edgeId,
          reason: "检查未通过，沿失败回退线打回上游修复并复验",
          auto_recheck: true,
          team_id: activeTeamId,
        }),
      "已提交打回修复与复验",
    );
  };

  useEffect(() => {
    if (!flashingEdgeId || busyAction === `rework:${flashingEdgeId}`) return;
    const timer = window.setTimeout(() => setFlashingEdgeId(null), 500);
    return () => window.clearTimeout(timer);
  }, [busyAction, flashingEdgeId]);

  const closeOverride = () => {
    setPendingOverride(null);
    setOverrideReason("");
  };

  const handleSubmitOverride = async () => {
    if (!pendingOverride) return;
    if (overrideReason.trim().length < 4) {
      toast("请填写至少 4 个字的例外放行理由", "warn");
      return;
    }
    closeOverride();
    await runAction(
      "override",
      () =>
        aiTeamSopApi.overrideNode(
          groupId,
          pendingOverride.nodeId,
          overrideReason.trim(),
          pendingOverride.target,
          "pass",
          activeTeamId,
        ),
      "已记录负责人例外放行留痕",
    );
  };

  const handleCaptureToSop = async () => {
    setBusyAction("capture");
    try {
      const tpl = await aiTeamSopApi.captureFromTask({
        group_id: groupId,
        name: `${taskTitle}标准流程`,
        team_id: activeTeamId,
      });
      toast(`已沉淀到画布流程库「${tpl.name}」`, "success");
      onCapturedTemplate(tpl);
    } catch (err) {
      toast(err instanceof Error ? err.message : "沉淀流程失败", "error");
    } finally {
      setBusyAction(null);
    }
  };

  const openArtifactPreview = async (artifact: SopArtifact) => {
    try {
      const full = await aiTeamSopApi.getArtifact(
        groupId,
        artifact.artifact_id,
        activeTeamId,
      );
      setPreviewArtifact(full);
    } catch (err) {
      toast(err instanceof Error ? err.message : "读取产物失败", "error");
    }
  };

  return (
    <div
      className={styles.sopRuntimeLayout}
      data-testid="task-sop-runtime-view"
    >
      <div className={styles.sopRuntimeMain}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "8px 14px",
            borderBottom: "1px solid var(--border-default)",
            background: "var(--bg-surface)",
            flexWrap: "wrap",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <GitBranch size={15} />
            <strong>
              {run.sop_name} (v{run.sop_version})
            </strong>
            <span
              className={`${styles.sopStatusPill} ${
                isSignedOff
                  ? styles.sopPillSuccess
                  : run.signoff_gate.allowed
                  ? styles.sopPillBrand
                  : run.status === "blocked"
                  ? styles.sopPillDanger
                  : styles.sopPillAmber
              }`}
            >
              {isSignedOff
                ? "已签收"
                : run.signoff_gate.allowed
                ? "门禁已解锁"
                : run.status === "blocked"
                ? "门禁拦截"
                : run.status === "running"
                ? "运行中"
                : "等待人工处理"}
            </span>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <Button
              size="small"
              type={displayMode === "canvas" ? "primary" : "default"}
              onClick={() => setDisplayMode("canvas")}
            >
              画布视图
            </Button>
            <Button
              size="small"
              type={displayMode === "list" ? "primary" : "default"}
              onClick={() => setDisplayMode("list")}
            >
              清单视图
            </Button>
            {run.sop_id && (
              <Button size="small" onClick={() => onEditTemplate(run.sop_id)}>
                编辑模板画布
              </Button>
            )}
            {isSignedOff && (
              <Button
                size="small"
                type="primary"
                icon={<Sparkles size={13} />}
                loading={busyAction === "capture"}
                onClick={() => void handleCaptureToSop()}
              >
                沉淀到画布流程库
              </Button>
            )}
          </div>
        </div>

        {displayMode === "canvas" ? (
          <SopFlowCanvas
            mode="detail"
            graph={autoLayout ? computeAutoLayout(run.graph) : run.graph}
            nodeStates={run.node_states}
            selectedNodeId={node?.id ?? null}
            flashingEdgeId={flashingEdgeId}
            onSelectNode={setSelectedNodeId}
            topLeftSlot={
              <div className={styles.sopCanvasPillBar}>
                <strong>运行态 SOP 画布</strong>
                <span style={{ color: "var(--text-muted)" }}>
                  点击节点查看右侧真实凭据与门禁控制
                </span>
              </div>
            }
            topRightSlot={
              <div className={styles.sopCanvasPillBar}>
                <Button size="small" onClick={() => setAutoLayout(true)}>
                  整理排布
                </Button>
              </div>
            }
          />
        ) : (
          <div
            style={{
              flex: 1,
              overflowY: "auto",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {run.graph.nodes.map((n, idx) => {
              const st = run.node_states[n.id];
              const status = runtimeStatusMeta(n.kind, st?.status);
              const km = SOP_NODE_KIND_META[n.kind] ?? SOP_NODE_KIND_META.agent;
              return (
                <div
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedNodeId(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedNodeId(n.id);
                    }
                  }}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "var(--bg-surface)",
                    border:
                      n.id === node?.id
                        ? "1.5px solid var(--accent-blue)"
                        : "1px solid var(--border-default)",
                    cursor: "pointer",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <strong>
                      {idx + 1}. {n.name} ({km.label})
                    </strong>
                    <span
                      className={`${styles.sopStatusPill} ${status.pillClass}`}
                    >
                      {status.label}
                      {typeof st?.exit_code === "number" &&
                        ` (exit ${st.exit_code})`}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--text-secondary)",
                      marginTop: 4,
                    }}
                  >
                    执行方：{st?.role || n.role} · {st?.summary || n.rule}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <TaskSopEvidencePanel
        run={run}
        node={node}
        nodeState={nodeState}
        subDecision={subDecision}
        nodeReceipts={nodeReceipts}
        nodeArtifacts={nodeArtifacts}
        rightTab={rightTab}
        isSignedOff={isSignedOff}
        isTaskOwner={isTaskOwner}
        isTaskApprover={isTaskApprover}
        busyAction={busyAction}
        roleOptions={roleOptions}
        overrideOpen={!!pendingOverride}
        overrideReason={overrideReason}
        expertModalOpen={expertModalOpen}
        selectedRole={selectedRole}
        previewArtifact={previewArtifact}
        onChangeRightTab={setRightTab}
        onTriggerRework={handleTriggerRework}
        onOpenOverride={(nodeId, target) =>
          setPendingOverride({ nodeId, target })
        }
        onCloseOverride={closeOverride}
        onChangeOverrideReason={setOverrideReason}
        onSubmitOverride={() => void handleSubmitOverride()}
        taskGoal={taskGoal}
        note={decisionDrafts[draftKey] ?? ""}
        onChangeNote={(value) => onChangeDecisionDraft(draftKey, value)}
        onSubmitDecision={(opt, note) => {
          if (!node) return;
          const decisionNode = subDecision ?? node;
          void runAction(
            `decision:${opt}`,
            async () => {
              const result = subDecision
                ? await aiTeamSopApi.executeNode(
                    groupId,
                    node.id,
                    {
                      decisions: {
                        [subDecision.node_id]: { decision: opt, note },
                      },
                      expected_run_rev: run.run_rev,
                      expected_deliverable_version: run.deliverable_version,
                    },
                    activeTeamId,
                  )
                : await aiTeamSopApi.submitDecision(
                    groupId,
                    node.id,
                    opt,
                    note,
                    activeTeamId,
                  );
              onChangeDecisionDraft(draftKey, "");
              return result;
            },
            (subDecision ?? nodeState)?.requires_output
              ? `已提交「${decisionNode.name}」的产出`
              : `已提交「${decisionNode.name}」的决定`,
          );
        }}
        onExecuteNode={() => {
          if (!node) return;
          void runAction(
            "exec",
            () => aiTeamSopApi.executeNode(groupId, node.id, {}, activeTeamId),
            `已提交节点「${node.name}」`,
          );
        }}
        onRerunFromNode={() => {
          if (!node) return;
          void runAction(
            "rerun",
            () =>
              aiTeamSopApi.rerunFromNode(groupId, node.id, {}, activeTeamId),
            `已从「${node.name}」重新触发`,
          );
        }}
        onOpenExpertModal={() => {
          if (!node) return;
          setSelectedRole({
            role: nodeState?.role || node.role,
            agent_id: nodeState?.agent_id ?? node.agent_id,
          });
          setExpertModalOpen(true);
        }}
        onCloseExpertModal={() => setExpertModalOpen(false)}
        onChangeSelectedRole={setSelectedRole}
        onSubmitAssignExpert={() => {
          if (!node || !selectedRole.role) return;
          setExpertModalOpen(false);
          void runAction(
            "assign",
            () =>
              aiTeamSopApi.assignExpert(
                groupId,
                node.id,
                selectedRole.role,
                selectedRole.agent_id,
                activeTeamId,
              ),
            `已将「${node.name}」调整为 ${selectedRole.role}`,
          );
        }}
        onOpenArtifact={(art) => void openArtifactPreview(art)}
        onCloseArtifact={() => setPreviewArtifact(null)}
        onCaptureToSop={() => void handleCaptureToSop()}
        onSignoff={(versions) =>
          highRisk ? setPendingSignoff(versions) : signoff(versions)
        }
      />
      <Modal
        title="确认签收高风险交付物"
        open={!!pendingSignoff}
        okText="仅保存验收结果"
        cancelText="取消"
        onCancel={() => setPendingSignoff(null)}
        onOk={() => pendingSignoff && signoff(pendingSignoff, true)}
      >
        此交付物涉及高风险操作。签收只保存验收结果，不执行外部操作。
      </Modal>
    </div>
  );
}
