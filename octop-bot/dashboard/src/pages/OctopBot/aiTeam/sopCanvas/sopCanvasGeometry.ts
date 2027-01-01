import type {
  SopEdgeType,
  SopGraph,
  SopNode,
  SopNodeKind,
  SopValidationIssue,
  SopValidationResult,
} from "../../../../api/modules/octopBot/sop";

export const SOP_NODE_W = 236;
export const SOP_NODE_H = 138;
export const SOP_MIN_SCALE = 0.4;

export interface NodeKindMeta {
  kind: SopNodeKind;
  label: string;
  short: string;
  desc: string;
  tone: "brand" | "info" | "amber" | "sky" | "purple";
  defaultRole: string;
  defaultExecutor: string;
}

export const SOP_NODE_KIND_META: Record<SopNodeKind, NodeKindMeta> = {
  agent: {
    kind: "agent",
    label: "专家节点",
    short: "Agent",
    desc: "由指定 AI 专家执行产出或修复任务",
    tone: "brand",
    defaultRole: "工程专家",
    defaultExecutor: "独立工作区",
  },
  check: {
    kind: "check",
    label: "自动检查",
    short: "Check",
    desc: "运行程序校验并校验真实退出码，失败锁签收",
    tone: "info",
    defaultRole: "系统校验",
    defaultExecutor: "deliverable_quality",
  },
  human: {
    kind: "human",
    label: "人工卡点",
    short: "Human",
    desc: "由业务负责人拍板决策或核验签收",
    tone: "amber",
    defaultRole: "负责人",
    defaultExecutor: "人工门禁",
  },
  preview: {
    kind: "preview",
    label: "预览构建",
    short: "Preview",
    desc: "打包可点击的交付预览产物供签收前核验",
    tone: "sky",
    defaultRole: "工程专家",
    defaultExecutor: "preview_build",
  },
  sub: {
    kind: "sub",
    label: "子流程",
    short: "Subflow",
    desc: "嵌套引用另一条已发布 SOP 画布并汇总状态",
    tone: "purple",
    defaultRole: "子流程",
    defaultExecutor: "嵌套 SOP",
  },
};

export const SOP_CHECK_CATALOG: Array<{
  id: string;
  label: string;
  desc: string;
}> = [
  {
    id: "deliverable_quality",
    label: "交付物质量门禁",
    desc: "检查正文非空、无占位符、章节与表格完整性",
  },
  {
    id: "data_reconcile",
    label: "结构化数据对账",
    desc: "核验明细行数、汇总金额与重复编号",
  },
  {
    id: "security_audit_gate",
    label: "安全与凭证扫描",
    desc: "拦截私钥、明文 Token 与高危越权标识",
  },
  {
    id: "python_script_gate",
    label: "Python 断言校验",
    desc: "运行隔离 Python 校验并验证真实 exit code",
  },
  {
    id: "pytest_subset_gate",
    label: "受控单元测试回归",
    desc: "在受控工作区执行 pytest 子集并返回真实退出码",
  },
];

export interface EdgeGeometry {
  path: string;
  labelX: number;
  labelY: number;
}

export function computeEdgeGeometry(
  fromNode: Pick<SopNode, "x" | "y">,
  toNode: Pick<SopNode, "x" | "y">,
  edgeType: SopEdgeType,
): EdgeGeometry {
  if (edgeType === "rework" || toNode.x <= fromNode.x + 20) {
    const sx = fromNode.x + SOP_NODE_W * 0.5;
    const sy = fromNode.y + SOP_NODE_H + 2;
    const tx = toNode.x + SOP_NODE_W * 0.5;
    const ty = toNode.y + SOP_NODE_H + 4;
    const span = Math.abs(sx - tx);
    const depth = 62 + Math.min(126, Math.round(span * 0.14));
    const bottomY = Math.max(fromNode.y, toNode.y) + SOP_NODE_H + depth;
    const path = `M ${sx} ${sy} C ${sx} ${bottomY}, ${tx} ${bottomY}, ${tx} ${ty}`;
    const labelX = (sx + tx) / 2;
    const labelY = 0.125 * sy + 0.75 * bottomY + 0.125 * ty;
    return { path, labelX, labelY };
  }
  const sx = fromNode.x + SOP_NODE_W;
  const sy = fromNode.y + SOP_NODE_H * 0.44;
  const tx = toNode.x - 2;
  const ty = toNode.y + SOP_NODE_H * 0.5;
  const dx = Math.max(38, Math.abs(tx - sx) * 0.42);
  const path = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${
    tx - dx
  } ${ty}, ${tx} ${ty}`;
  return {
    path,
    labelX: (sx + tx) / 2,
    labelY: (sy + ty) / 2 - 14,
  };
}

export interface CanvasViewport {
  x: number;
  y: number;
  scale: number;
}

export function computeFitViewport(
  nodes: SopNode[],
  stageWidth: number,
  stageHeight: number,
): CanvasViewport {
  if (!nodes.length || stageWidth < 40 || stageHeight < 40) {
    return { x: 24, y: 44, scale: 0.9 };
  }
  const minX = Math.min(...nodes.map((n) => n.x));
  const maxX = Math.max(...nodes.map((n) => n.x + SOP_NODE_W));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxY = Math.max(...nodes.map((n) => n.y + SOP_NODE_H + 108));
  const gw = Math.max(260, maxX - minX);
  const gh = Math.max(180, maxY - minY);
  const padX = 44;
  const padY = 60;
  const rawScale = Math.min(
    (stageWidth - padX * 2) / gw,
    (stageHeight - padY * 2) / gh,
  );
  const scale = Number(
    Math.min(1.04, Math.max(SOP_MIN_SCALE, rawScale)).toFixed(2),
  );
  return {
    scale,
    x: Math.round((stageWidth - gw * scale) / 2 - minX * scale),
    y: Math.round((stageHeight - gh * scale) / 2 - minY * scale + 8),
  };
}

export function computeAutoLayout(graph: SopGraph): SopGraph {
  const nodes = graph.nodes.map((n, idx) => ({
    ...n,
    x: 44 + idx * 328,
    y: 108 + (graph.nodes.length > 4 && idx % 2 === 1 ? 26 : 0),
  }));
  return { ...graph, nodes };
}

export function computeMiniViewBox(nodes: SopNode[]): string {
  if (!nodes.length) return "0 0 420 180";
  const minX = Math.min(...nodes.map((n) => n.x)) - 14;
  const maxX = Math.max(...nodes.map((n) => n.x + SOP_NODE_W)) + 14;
  const minY = Math.min(...nodes.map((n) => n.y)) - 16;
  const maxY = Math.max(...nodes.map((n) => n.y + SOP_NODE_H)) + 76;
  return `${minX} ${minY} ${Math.max(400, maxX - minX)} ${Math.max(
    180,
    maxY - minY,
  )}`;
}

export function pytestPaths(node: SopNode): string[] {
  const paths = node.check_params?.paths ?? node.check_params?.test_paths;
  if (typeof paths === "string") return [paths];
  return Array.isArray(paths) && paths.every((path) => typeof path === "string")
    ? paths
    : [];
}

export function validateSopGraphClient(
  graph: SopGraph,
  rootSopId?: string | null,
): SopValidationResult {
  const errors: SopValidationIssue[] = [];
  const warnings: SopValidationIssue[] = [];
  const nodeMap = new Map<string, SopNode>();

  if (!graph.nodes.length) {
    errors.push({ code: "empty_graph", message: "画布至少需要 1 个节点" });
    return { valid: false, errors, warnings };
  }

  for (const node of graph.nodes) {
    if (!node.id.trim()) {
      errors.push({ code: "missing_node_id", message: "存在缺少 ID 的节点" });
      continue;
    }
    if (nodeMap.has(node.id)) {
      errors.push({
        code: "duplicate_node_id",
        message: `节点 ID 重复：${node.id}`,
        node_id: node.id,
      });
    }
    nodeMap.set(node.id, node);
    if (!node.name.trim()) {
      errors.push({
        code: "empty_node_name",
        message: "节点名称不能为空",
        node_id: node.id,
      });
    }
    if (node.kind === "check" && node.check_id === "pytest_subset_gate") {
      const paths = pytestPaths(node);
      if (!paths.length || paths.some((path) => !path.trim())) {
        errors.push({
          code: "missing_test_paths",
          message: `检查节点「${node.name}」需要填写 pytest 测试路径`,
          node_id: node.id,
        });
      }
    }
    if (node.kind === "sub") {
      if (!node.sub_sop_id) {
        errors.push({
          code: "missing_subflow_target",
          message: `子流程节点「${node.name}」尚未选择引用的 SOP 模板`,
          node_id: node.id,
        });
      } else if (rootSopId && node.sub_sop_id === rootSopId) {
        errors.push({
          code: "subflow_self_cycle",
          message: `子流程节点「${node.name}」不能引用当前模板自身`,
          node_id: node.id,
        });
      }
    }
  }

  const forwardAdj = new Map<string, string[]>();
  const reverseAdj = new Map<string, string[]>();
  for (const id of nodeMap.keys()) {
    forwardAdj.set(id, []);
    reverseAdj.set(id, []);
  }

  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) {
      errors.push({
        code: "dangling_edge",
        message: `连线「${edge.label || edge.id}」指向不存在的节点`,
        edge_id: edge.id,
      });
      continue;
    }
    if (edge.from === edge.to) {
      errors.push({
        code: "self_loop",
        message: `节点不能直接连接自身（${edge.label || edge.id}）`,
        edge_id: edge.id,
      });
      continue;
    }
    if (edge.type === "rework") {
      const cap = edge.max_traversals ?? 3;
      if (cap < 1 || cap > 10) {
        errors.push({
          code: "invalid_rework_cap",
          message: "失败回退上限必须在 1 到 10 次之间",
          edge_id: edge.id,
        });
      }
    } else {
      forwardAdj.get(edge.from)?.push(edge.to);
      reverseAdj.get(edge.to)?.push(edge.from);
    }
  }

  // Kahn's topological cycle check on forward (normal + cond) edges
  const inDegree = new Map<string, number>();
  for (const id of nodeMap.keys()) inDegree.set(id, 0);
  for (const targets of forwardAdj.values()) {
    for (const t of targets) inDegree.set(t, (inDegree.get(t) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length) {
    const cur = queue.shift()!;
    visited += 1;
    for (const nxt of forwardAdj.get(cur) ?? []) {
      const nextDeg = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }
  if (visited < nodeMap.size) {
    errors.push({
      code: "forward_cycle",
      message: "正常流转/条件连线中存在闭环，请改为红色「失败打回线」",
    });
  }

  // Verify every rework edge targets an upstream ancestor
  for (const edge of graph.edges) {
    if (
      edge.type !== "rework" ||
      !nodeMap.has(edge.from) ||
      !nodeMap.has(edge.to)
    ) {
      continue;
    }
    const seen = new Set<string>();
    const stack = [...(reverseAdj.get(edge.from) ?? [])];
    while (stack.length) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const prev of reverseAdj.get(cur) ?? []) stack.push(prev);
    }
    if (!seen.has(edge.to)) {
      errors.push({
        code: "rework_not_upstream",
        message: `失败打回线「${edge.label || edge.id}」必须指向前置上游节点`,
        edge_id: edge.id,
      });
    }
  }

  if (!graph.nodes.some((n) => n.kind === "human")) {
    warnings.push({
      code: "no_human_gate",
      message: "建议保留至少一个「人工卡点」作为最终签收门禁",
    });
  }

  return { valid: errors.length === 0, errors, warnings };
}

export interface StudioHistoryState {
  past: SopGraph[];
  present: SopGraph;
  future: SopGraph[];
  dirty: boolean;
}

export type StudioHistoryAction =
  | { type: "RESET"; graph: SopGraph; dirty?: boolean }
  | { type: "COMMIT"; graph: SopGraph }
  | { type: "UNDO" }
  | { type: "REDO" }
  | { type: "MARK_SAVED" };

const MAX_HISTORY = 40;

export function cloneGraph(graph: SopGraph): SopGraph {
  return JSON.parse(JSON.stringify(graph)) as SopGraph;
}

export function studioHistoryReducer(
  state: StudioHistoryState,
  action: StudioHistoryAction,
): StudioHistoryState {
  switch (action.type) {
    case "RESET":
      return {
        past: [],
        present: cloneGraph(action.graph),
        future: [],
        dirty: Boolean(action.dirty),
      };
    case "COMMIT": {
      const nextPast = [...state.past, cloneGraph(state.present)].slice(
        -MAX_HISTORY,
      );
      return {
        past: nextPast,
        present: cloneGraph(action.graph),
        future: [],
        dirty: true,
      };
    }
    case "UNDO": {
      if (!state.past.length) return state;
      const previous = state.past[state.past.length - 1];
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [cloneGraph(state.present), ...state.future].slice(
          0,
          MAX_HISTORY,
        ),
        dirty: true,
      };
    }
    case "REDO": {
      if (!state.future.length) return state;
      const next = state.future[0];
      return {
        past: [...state.past, cloneGraph(state.present)].slice(-MAX_HISTORY),
        present: next,
        future: state.future.slice(1),
        dirty: true,
      };
    }
    case "MARK_SAVED":
      return { ...state, dirty: false };
    default:
      return state;
  }
}

export function createBlankSopGraph(): SopGraph {
  return {
    schema_version: 1,
    nodes: [
      {
        id: "sn1",
        name: "专家执行产出",
        short_name: "专家执行",
        kind: "agent",
        role: "工程专家",
        agent_id: "ai-executor",
        executor: "独立工作区",
        rule: "按任务目标输出初版产物与修改说明",
        x: 48,
        y: 108,
      },
      {
        id: "sn2",
        name: "系统自动校验",
        short_name: "自动校验",
        kind: "check",
        role: "系统校验",
        executor: "deliverable_quality",
        check_id: "deliverable_quality",
        check_params: {},
        rule: "真实程序校验退出码为 0 才允许进入签收",
        x: 376,
        y: 108,
      },
      {
        id: "sn3",
        name: "负责人核验签收",
        short_name: "人工签收",
        kind: "human",
        role: "负责人",
        executor: "人工门禁",
        rule: "核对真实凭据后最终签收交付",
        x: 704,
        y: 108,
      },
    ],
    edges: [
      {
        id: "se1",
        from: "sn1",
        to: "sn2",
        type: "normal",
        label: "提交校验",
      },
      {
        id: "se2",
        from: "sn2",
        to: "sn3",
        type: "normal",
        label: "exit 0 通过",
      },
      {
        id: "se3",
        from: "sn2",
        to: "sn1",
        type: "rework",
        label: "失败打回修复",
        max_traversals: 3,
      },
    ],
  };
}
