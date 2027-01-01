import { useState } from "react";
import { Alert, Button, Input, InputNumber, Select } from "antd";
import type {
  SopEdge,
  SopEdgeCondition,
  SopEdgeType,
  SopGraph,
  SopNode,
  SopNodeKind,
  SopTemplate,
  SopValidationResult,
} from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";
import { SopRoleSelect, type SopRoleOption } from "./SopRoleSelect";
import {
  pytestPaths,
  SOP_CHECK_CATALOG,
  SOP_NODE_KIND_META,
} from "./sopCanvasGeometry";

export interface SopStudioInspectorProps {
  name: string;
  description: string;
  graph: SopGraph;
  selectedNode: SopNode | null;
  selectedEdge: SopEdge | null;
  validation: SopValidationResult;
  allTemplates: SopTemplate[];
  currentSopId: string | null;
  roleOptions: SopRoleOption[];
  saving: boolean;
  onChangeMeta: (patch: { name?: string; description?: string }) => void;
  onUpdateNode: (nodeId: string, patch: Partial<SopNode>) => void;
  onDeleteNode: (nodeId: string) => void;
  onQuickConnect: (fromId: string, type: SopEdgeType) => void;
  onUpdateEdge: (edgeId: string, patch: Partial<SopEdge>) => void;
  onDeleteEdge: (edgeId: string) => void;
  onSave: (andLaunch: boolean) => void;
}

function parsePaths(text: string) {
  return text
    .split("\n")
    .map((path) => path.trim())
    .filter(Boolean);
}

function PytestPathsField({
  node,
  onUpdateNode,
}: {
  node: SopNode;
  onUpdateNode: SopStudioInspectorProps["onUpdateNode"];
}) {
  const [text, setText] = useState("");
  const saved = pytestPaths(node).join("\n");
  return (
    <div>
      <div style={{ fontSize: 12, marginBottom: 4 }}>
        pytest 测试路径（必填，每行一个工作区相对路径）
      </div>
      <Input.TextArea
        aria-label="pytest 测试路径"
        required
        rows={3}
        placeholder="tests/test_example.py::test_case"
        value={parsePaths(text).join("\n") === saved ? text : saved}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const check_params = { ...node.check_params };
          delete check_params.test_paths;
          check_params.paths = parsePaths(raw);
          onUpdateNode(node.id, { check_params });
        }}
      />
    </div>
  );
}

export function SopStudioInspector({
  name,
  description,
  graph,
  selectedNode,
  selectedEdge,
  validation,
  allTemplates,
  currentSopId,
  roleOptions,
  saving,
  onChangeMeta,
  onUpdateNode,
  onDeleteNode,
  onQuickConnect,
  onUpdateEdge,
  onDeleteEdge,
  onSave,
}: SopStudioInspectorProps) {
  const publishableSubflows = allTemplates.filter(
    (t) => t.sop_id !== currentSopId && t.enabled && t.published_version > 0,
  );

  return (
    <aside className={styles.sopStudioInspector}>
      {!validation.valid && (
        <Alert
          type="error"
          showIcon
          message={`拓扑存在 ${validation.errors.length} 处错误`}
          description={validation.errors.map((err) => err.message).join("；")}
        />
      )}
      {validation.valid && validation.warnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={validation.warnings[0].message}
        />
      )}

      {selectedNode ? (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <strong>节点属性配置</strong>
            <Button
              size="small"
              danger
              disabled={graph.nodes.length <= 1}
              onClick={() => onDeleteNode(selectedNode.id)}
            >
              删除节点
            </Button>
          </div>

          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>节点名称</div>
            <Input
              value={selectedNode.name}
              onChange={(e) =>
                onUpdateNode(selectedNode.id, {
                  name: e.target.value,
                  short_name: e.target.value.slice(0, 6),
                })
              }
            />
          </div>

          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>节点类型</div>
            <Select<SopNodeKind>
              style={{ width: "100%" }}
              value={selectedNode.kind}
              options={Object.values(SOP_NODE_KIND_META).map((m) => ({
                value: m.kind,
                label: `${m.label} (${m.short})`,
              }))}
              onChange={(kind) => {
                const meta = SOP_NODE_KIND_META[kind];
                onUpdateNode(selectedNode.id, {
                  kind,
                  role: meta.defaultRole,
                  agent_id: "",
                  executor: meta.defaultExecutor,
                  check_id:
                    kind === "check"
                      ? selectedNode.check_id || "deliverable_quality"
                      : "",
                  preview_format: kind === "preview" ? "html" : undefined,
                });
              }}
            />
          </div>

          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>
              负责专家 / 执行方
            </div>
            <SopRoleSelect
              value={selectedNode}
              kind={selectedNode.kind}
              roleOptions={roleOptions}
              onChange={(expert) => onUpdateNode(selectedNode.id, expert)}
            />
          </div>

          {selectedNode.kind === "check" && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                服务端校验器（真实执行并返回退出码）
              </div>
              <Select
                aria-label="服务端校验器"
                style={{ width: "100%" }}
                value={selectedNode.check_id || "deliverable_quality"}
                options={SOP_CHECK_CATALOG.map((c) => ({
                  value: c.id,
                  label: `${c.label} (${c.id})`,
                }))}
                onChange={(check_id) =>
                  onUpdateNode(selectedNode.id, {
                    check_id,
                    executor: check_id,
                  })
                }
              />
            </div>
          )}

          {selectedNode.kind === "check" &&
            selectedNode.check_id === "pytest_subset_gate" && (
              <PytestPathsField
                key={selectedNode.id}
                node={selectedNode}
                onUpdateNode={onUpdateNode}
              />
            )}

          {selectedNode.kind === "human" && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                拍板选项（逗号分隔。留空时，起始人工节点须提交产出，中间节点可确认通过，末尾节点用于签收）
              </div>
              <Input
                value={(selectedNode.decision_options ?? []).join("，")}
                placeholder="例如：批准放行，退回补充"
                onChange={(e) => {
                  const options = e.target.value
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  onUpdateNode(selectedNode.id, { decision_options: options });
                }}
              />
            </div>
          )}

          {selectedNode.kind === "preview" && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 4 }}>预览产物格式</div>
              <Select<"html" | "markdown" | "json">
                style={{ width: "100%" }}
                value={selectedNode.preview_format || "html"}
                options={[
                  { value: "html", label: "HTML 可交互预览页" },
                  { value: "markdown", label: "Markdown 报告预览" },
                  { value: "json", label: "JSON 结构化校验包" },
                ]}
                onChange={(preview_format) =>
                  onUpdateNode(selectedNode.id, { preview_format })
                }
              />
            </div>
          )}

          {selectedNode.kind === "sub" && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                嵌套引用的已发布 SOP 模板
              </div>
              <Select
                style={{ width: "100%" }}
                placeholder="选择已发布的 SOP 模板"
                value={selectedNode.sub_sop_id || undefined}
                options={publishableSubflows.map((t) => ({
                  value: t.sop_id,
                  label: `${t.name} (v${t.published_version})`,
                }))}
                onChange={(sub_sop_id) => {
                  const found = publishableSubflows.find(
                    (t) => t.sop_id === sub_sop_id,
                  );
                  onUpdateNode(selectedNode.id, {
                    sub_sop_id,
                    sub_sop_version_id: found?.published_version_id || "",
                    executor: found
                      ? `${found.name} v${found.published_version}`
                      : "嵌套 SOP",
                  });
                }}
              />
            </div>
          )}

          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>
              节点说明与验收标准
            </div>
            <Input.TextArea
              rows={3}
              value={selectedNode.rule || ""}
              onChange={(e) =>
                onUpdateNode(selectedNode.id, { rule: e.target.value })
              }
            />
          </div>

          <div
            style={{
              display: "flex",
              gap: 6,
              flexWrap: "wrap",
              paddingTop: 4,
            }}
          >
            <Button
              size="small"
              onClick={() => onQuickConnect(selectedNode.id, "normal")}
            >
              → 连到下一节点
            </Button>
            <Button
              size="small"
              danger
              onClick={() => onQuickConnect(selectedNode.id, "rework")}
            >
              ↺ 补失败回退线
            </Button>
          </div>
        </>
      ) : selectedEdge ? (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <strong>连线路由配置</strong>
            <Button
              size="small"
              danger
              onClick={() => onDeleteEdge(selectedEdge.id)}
            >
              删除连线
            </Button>
          </div>

          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            {graph.nodes.find((n) => n.id === selectedEdge.from)?.name ||
              selectedEdge.from}{" "}
            →{" "}
            {graph.nodes.find((n) => n.id === selectedEdge.to)?.name ||
              selectedEdge.to}
          </div>

          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>连线类型</div>
            <Select<SopEdgeType>
              style={{ width: "100%" }}
              value={selectedEdge.type}
              options={[
                { value: "normal", label: "正常推进（通过流转）" },
                { value: "rework", label: "失败打回（Rework 回退环）" },
                { value: "cond", label: "条件路由（结构化条件分支）" },
              ]}
              onChange={(type) =>
                onUpdateEdge(selectedEdge.id, {
                  type,
                  max_traversals:
                    type === "rework"
                      ? selectedEdge.max_traversals ?? 3
                      : undefined,
                  condition:
                    type === "cond"
                      ? selectedEdge.condition ?? {
                          op: "exit_code_eq",
                          value: 0,
                        }
                      : null,
                })
              }
            />
          </div>

          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>连线标签</div>
            <Input
              value={selectedEdge.label || ""}
              onChange={(e) =>
                onUpdateEdge(selectedEdge.id, { label: e.target.value })
              }
            />
          </div>

          {selectedEdge.type === "rework" && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 4 }}>
                最大回退次数上限（防死循环，1-10）
              </div>
              <InputNumber
                min={1}
                max={10}
                style={{ width: "100%" }}
                value={selectedEdge.max_traversals ?? 3}
                onChange={(val) =>
                  onUpdateEdge(selectedEdge.id, {
                    max_traversals: Number(val || 3),
                  })
                }
              />
            </div>
          )}

          {selectedEdge.type === "cond" && (
            <>
              <div>
                <div style={{ fontSize: 12, marginBottom: 4 }}>
                  条件判断规则
                </div>
                <Select<SopEdgeCondition["op"]>
                  style={{ width: "100%" }}
                  value={selectedEdge.condition?.op || "exit_code_eq"}
                  options={[
                    {
                      value: "exit_code_eq",
                      label: "退出码等于 (exit_code_eq)",
                    },
                    { value: "all_checks_passed", label: "全部检查通过" },
                    { value: "decision_eq", label: "人工拍板选项等于" },
                    { value: "field_contains", label: "摘要包含关键字" },
                    { value: "always", label: "默认兜底路径" },
                  ]}
                  onChange={(op) =>
                    onUpdateEdge(selectedEdge.id, {
                      condition: {
                        op,
                        value:
                          op === "exit_code_eq"
                            ? 0
                            : op === "all_checks_passed"
                            ? true
                            : "",
                      },
                    })
                  }
                />
              </div>
              {selectedEdge.condition?.op &&
                selectedEdge.condition.op !== "always" && (
                  <div>
                    <div style={{ fontSize: 12, marginBottom: 4 }}>
                      条件期望值
                    </div>
                    <Input
                      value={String(selectedEdge.condition.value ?? "")}
                      onChange={(e) => {
                        const op = selectedEdge.condition!.op;
                        const raw = e.target.value;
                        const value =
                          op === "exit_code_eq"
                            ? Number(raw || 0)
                            : op === "all_checks_passed"
                            ? raw !== "false"
                            : raw;
                        onUpdateEdge(selectedEdge.id, {
                          condition: { ...selectedEdge.condition!, value },
                        });
                      }}
                    />
                  </div>
                )}
            </>
          )}
        </>
      ) : (
        <>
          <strong>SOP 画布基本信息</strong>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>流程名称</div>
            <Input
              value={name}
              placeholder="输入 SOP 流程名称"
              onChange={(e) => onChangeMeta({ name: e.target.value })}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4 }}>适用场景说明</div>
            <Input.TextArea
              rows={3}
              value={description}
              onChange={(e) => onChangeMeta({ description: e.target.value })}
            />
          </div>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
            共 <strong>{graph.nodes.length}</strong> 个节点、
            <strong>{graph.edges.length}</strong> 条连线（含{" "}
            <strong>
              {graph.edges.filter((e) => e.type === "rework").length}
            </strong>{" "}
            条失败打回环）。点击任意节点或连线即可修改属性。
          </div>
        </>
      )}

      <div
        style={{
          marginTop: "auto",
          paddingTop: 12,
          borderTop: "1px solid var(--border-default)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <Button
          type="primary"
          loading={saving}
          disabled={!validation.valid}
          onClick={() => onSave(true)}
        >
          保存发布并发起任务
        </Button>
        <Button
          loading={saving}
          disabled={!validation.valid}
          onClick={() => onSave(false)}
        >
          保存并发布新版本
        </Button>
      </div>
    </aside>
  );
}
