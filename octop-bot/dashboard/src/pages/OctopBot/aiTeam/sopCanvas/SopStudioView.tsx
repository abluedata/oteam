import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { Button } from "antd";
import { Redo2, Undo2 } from "lucide-react";
import {
  aiTeamSopApi,
  type SopAiEditSuggestion,
  type SopEdge,
  type SopEdgeType,
  type SopGraph,
  type SopNode,
  type SopNodeKind,
  type SopTemplate,
} from "../../../../api/modules/octopBot/sop";
import type { ToastFn } from "../../modals/modalHelpers";
import styles from "../../AiTeamWorkspace.module.less";
import { SopFlowCanvas } from "./SopFlowCanvas";
import {
  cloneGraph,
  computeAutoLayout,
  createBlankSopGraph,
  SOP_NODE_KIND_META,
  studioHistoryReducer,
  validateSopGraphClient,
} from "./sopCanvasGeometry";
import type { SopRoleOption } from "./SopRoleSelect";
import { SopStudioInspector } from "./SopStudioInspector";
import { SopStudioSidebar } from "./SopStudioSidebar";

export interface SopStudioViewProps {
  templates: SopTemplate[];
  initialSopId: string | null;
  activeTeamId: string | null;
  roleOptions: SopRoleOption[];
  onBack: () => void;
  onTemplatesChanged: () => Promise<void>;
  onLaunchWithSop: (sop: SopTemplate) => void;
  toast: ToastFn;
}

export function SopStudioView(props: SopStudioViewProps) {
  return (
    <StudioSession
      key={JSON.stringify([props.activeTeamId, props.initialSopId])}
      {...props}
    />
  );
}

function StudioSession(props: SopStudioViewProps) {
  const { initialSopId, activeTeamId, onBack } = props;
  const templates = props.templates.filter(
    (t) =>
      !activeTeamId || !t.user_group_id || t.user_group_id === activeTeamId,
  );
  const listed = templates.find((t) => t.sop_id === initialSopId);
  const [initial, setInitial] = useState(initialSopId ? listed : null);
  const [error, setError] = useState("");
  const [editorKey, resetEditor] = useReducer((key: number) => key + 1, 0);

  useEffect(() => {
    if (initial !== undefined || !initialSopId) return;
    if (listed) {
      setInitial(listed);
      return;
    }
    let cancelled = false;
    aiTeamSopApi.getTemplate(initialSopId, activeTeamId).then(
      (tpl) => {
        if (!cancelled) setInitial(tpl);
      },
      (err) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : "模板加载失败");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [initial, initialSopId, activeTeamId, listed]);

  if (initial === undefined) {
    return (
      <div data-testid="sop-studio-view">
        <Button onClick={onBack}>返回团队看板</Button>
        <div role="status">{error || "正在加载 SOP 模板…"}</div>
      </div>
    );
  }
  return (
    <StudioEditor
      key={editorKey}
      {...props}
      templates={templates}
      initial={initial}
      onSelectTemplate={(id) => {
        const next =
          id === "__new__" ? null : templates.find((t) => t.sop_id === id);
        if (next === undefined) return;
        setInitial(next);
        resetEditor();
      }}
    />
  );
}

interface StudioSuggestion extends SopAiEditSuggestion {
  teamId: string | null;
  templateId: string;
}

function StudioEditor({
  templates,
  initial,
  onSelectTemplate,
  activeTeamId,
  roleOptions,
  onBack,
  onTemplatesChanged,
  onLaunchWithSop,
  toast,
}: SopStudioViewProps & {
  initial: SopTemplate | null;
  onSelectTemplate: (id: string) => void;
}) {
  const [template, setTemplate] = useState(initial);
  const currentSopId = template?.sop_id ?? null;
  const publishedVersion = template?.published_version ?? 0;
  const [name, setName] = useState(initial?.name ?? "新团队标准流程");
  const [description, setDescription] = useState(
    initial?.description ??
      "可视化编排专家、自动检查与失败打回闭环，保存后即可一键发起。",
  );
  const [history, dispatch] = useReducer(
    studioHistoryReducer,
    initial,
    (tpl) => ({
      past: [],
      present: tpl?.draft ?? createBlankSopGraph(),
      future: [],
      dirty: !tpl,
    }),
  );
  const [dragPreview, setDragPreview] = useState<SopGraph | null>(null);
  const liveGraph = dragPreview ?? history.present;
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    liveGraph.nodes[0]?.id ?? null,
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [connectMode, setConnectMode] = useState<SopEdgeType | null>(null);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<StudioSuggestion | null>(
    null,
  );
  const dirty =
    history.dirty ||
    !!dragPreview ||
    name.trim() !== template?.name ||
    description.trim() !== template?.description;
  const draft = useMemo(
    () => ({ name, description, graph: liveGraph }),
    [name, description, liveGraph],
  );
  const listed = templates.find((item) => item.sop_id === currentSopId);
  const snapshot = { activeTeamId, template, listed, draft, dirty };
  const latest = useRef<typeof snapshot | null>(snapshot);
  useLayoutEffect(() => {
    latest.current = { ...snapshot };
    return () => {
      latest.current = null;
    };
  });

  function matchesDraft(
    suggestion: StudioSuggestion,
    current = latest.current,
  ) {
    return (
      current !== null &&
      !current.dirty &&
      suggestion.teamId === current.activeTeamId &&
      suggestion.templateId === current.template?.sop_id &&
      suggestion.base_revision === current.template.draft_revision &&
      suggestion.base_revision >= (current.listed?.draft_revision ?? 0)
    );
  }

  const validation = useMemo(
    () => validateSopGraphClient(liveGraph, currentSopId),
    [liveGraph, currentSopId],
  );
  const selectedNode =
    liveGraph.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const selectedEdge =
    liveGraph.edges.find((e) => e.id === selectedEdgeId) ?? null;
  const commitGraph = (next: SopGraph) => {
    setDragPreview(null);
    dispatch({ type: "COMMIT", graph: next });
  };

  const addNode = (kind: SopNodeKind) => {
    const meta = SOP_NODE_KIND_META[kind];
    const next = cloneGraph(liveGraph);
    const maxX = next.nodes.length
      ? Math.max(...next.nodes.map((n) => n.x))
      : -260;
    const prev = next.nodes[next.nodes.length - 1];
    const id = `n_${Date.now().toString(36).slice(-5)}`;
    const node: SopNode = {
      id,
      name: `新${meta.label}`,
      short_name: meta.label,
      kind,
      role: meta.defaultRole,
      executor: meta.defaultExecutor,
      check_id: kind === "check" ? "deliverable_quality" : "",
      preview_format: kind === "preview" ? "html" : undefined,
      rule: meta.desc,
      x: maxX + 328,
      y: prev ? prev.y : 108,
    };
    next.nodes.push(node);
    if (prev) {
      next.edges.push({
        id: `e_${Date.now().toString(36).slice(-5)}`,
        from: prev.id,
        to: id,
        type: "normal",
        label: "流转",
      });
    }
    commitGraph(next);
    setSelectedNodeId(id);
    setSelectedEdgeId(null);
  };

  const connectNodes = (fromId: string, toId: string, type: SopEdgeType) => {
    if (fromId === toId) return;
    if (
      liveGraph.edges.some(
        (e) => e.from === fromId && e.to === toId && e.type === type,
      )
    ) {
      toast("这两个节点之间已有相同类型连线", "warn");
      return;
    }
    const next = cloneGraph(liveGraph);
    const edge: SopEdge = {
      id: `e_${Date.now().toString(36).slice(-5)}`,
      from: fromId,
      to: toId,
      type,
      label:
        type === "rework"
          ? "失败打回修复"
          : type === "cond"
          ? "条件路由"
          : "通过流转",
      max_traversals: type === "rework" ? 3 : undefined,
      condition: type === "cond" ? { op: "exit_code_eq", value: 0 } : null,
    };
    next.edges.push(edge);
    commitGraph(next);
    setSelectedEdgeId(edge.id);
    setSelectedNodeId(null);
    toast(
      type === "rework" ? "已建立红色失败打回连线" : "已建立节点连线",
      "success",
    );
  };

  const handleSelectNode = (nodeId: string) => {
    if (connectMode) {
      if (!connectSourceId) {
        setConnectSourceId(nodeId);
        setSelectedNodeId(nodeId);
        toast("已选起点节点，请点击目标节点完成连线", "info");
        return;
      }
      if (connectSourceId !== nodeId)
        connectNodes(connectSourceId, nodeId, connectMode);
      setConnectSourceId(null);
      setConnectMode(null);
      return;
    }
    setSelectedNodeId(nodeId);
    setSelectedEdgeId(null);
  };

  const syncDraft = async (publish: boolean) => {
    const payload = {
      name: name.trim() || "新团队标准流程",
      description: description.trim(),
      graph: liveGraph,
      team_id: activeTeamId,
    };
    const saved = template
      ? await aiTeamSopApi.updateDraft(template.sop_id, {
          ...payload,
          expected_revision: template.draft_revision,
        })
      : await aiTeamSopApi.createTemplate({
          ...payload,
          source_label: "画布新建",
          publish,
        });
    if (!latest.current) return null;
    // PUT 已递增草稿版本，即使随后发布失败也要保留新版本号。
    setTemplate(saved);
    latest.current.template = saved;
    latest.current.dirty = latest.current.draft !== draft;
    if (!latest.current.dirty) dispatch({ type: "MARK_SAVED" });
    return saved;
  };

  const handleSaveAndPublish = async (andLaunch: boolean) => {
    if (saving) return;
    if (!name.trim()) {
      toast("请先填写 SOP 流程名称", "warn");
      return;
    }
    setSaving(true);
    setAiSuggestion(null);
    try {
      const synced = await syncDraft(true);
      if (!synced) return;
      const saved = template
        ? await aiTeamSopApi.publishTemplate(
            synced.sop_id,
            synced.draft_revision,
            activeTeamId,
          )
        : synced;
      if (!latest.current) return;
      setTemplate(saved);
      await onTemplatesChanged();
      if (!latest.current) return;
      toast(
        `SOP 画布「${saved.name}」已发布 v${saved.published_version}`,
        "success",
      );
      if (andLaunch && latest.current.draft === draft) onLaunchWithSop(saved);
    } catch (err) {
      if (latest.current)
        toast(err instanceof Error ? err.message : "保存发布失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleAiSuggest = async (instructionText: string) => {
    const trimmed = instructionText.trim();
    if (!trimmed || aiLoading || saving) return;
    setAiLoading(true);
    setAiSuggestion(null);
    try {
      let target = template;
      if (!target || dirty) {
        setSaving(true);
        try {
          target = await syncDraft(false);
          if (!target) return;
          if (!template) await onTemplatesChanged();
        } finally {
          setSaving(false);
        }
      }
      if (!latest.current || latest.current.dirty) return;
      const result = await aiTeamSopApi.suggestEdit(target.sop_id, {
        instruction: trimmed,
        base_revision: target.draft_revision,
        team_id: activeTeamId,
      });
      const suggestion = {
        ...result,
        teamId: activeTeamId,
        templateId: target.sop_id,
      };
      if (
        result.base_revision !== target.draft_revision ||
        !matchesDraft(suggestion)
      )
        return;
      setAiSuggestion(suggestion);
      setAiPrompt("");
    } catch (err) {
      if (latest.current)
        toast(err instanceof Error ? err.message : "增量建议生成失败", "error");
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className={styles.sopStudioLayout} data-testid="sop-studio-view">
      <SopStudioSidebar
        templates={template && !listed ? [template, ...templates] : templates}
        currentSopId={currentSopId}
        aiPrompt={aiPrompt}
        aiLoading={aiLoading}
        aiSuggestion={
          aiSuggestion && matchesDraft(aiSuggestion, snapshot)
            ? aiSuggestion
            : null
        }
        onBack={onBack}
        onSelectTemplate={onSelectTemplate}
        onAddNode={addNode}
        onChangeAiPrompt={setAiPrompt}
        onSubmitAiPrompt={(text) => void handleAiSuggest(text)}
        onApplyAiSuggestion={() => {
          if (!aiSuggestion || !matchesDraft(aiSuggestion)) return;
          commitGraph(aiSuggestion.preview_graph);
          setAiSuggestion(null);
          toast("已应用小 O 增量变更，可随时撤销", "success");
        }}
        onDismissAiSuggestion={() => setAiSuggestion(null)}
      />

      <SopFlowCanvas
        mode="studio"
        graph={liveGraph}
        selectedNodeId={selectedNodeId}
        selectedEdgeId={selectedEdgeId}
        connectMode={connectMode}
        onSelectNode={handleSelectNode}
        onSelectEdge={(eid) => {
          setSelectedEdgeId(eid);
          setSelectedNodeId(null);
        }}
        onClearSelection={() => {
          setSelectedNodeId(null);
          setSelectedEdgeId(null);
        }}
        onMoveNodePreview={(nid, x, y) => {
          setDragPreview({
            ...history.present,
            nodes: history.present.nodes.map((n) =>
              n.id === nid ? { ...n, x, y } : n,
            ),
          });
        }}
        onMoveNodeCommit={(nid, x, y) => {
          const next = cloneGraph(liveGraph);
          const target = next.nodes.find((n) => n.id === nid);
          if (target) {
            target.x = x;
            target.y = y;
          }
          commitGraph(next);
        }}
        onConnectNodes={connectNodes}
        topLeftSlot={
          <>
            <div className={styles.sopCanvasPillBar}>
              <strong>{name}</strong>
              <span
                className={`${styles.sopStatusPill} ${
                  dirty ? styles.sopPillAmber : styles.sopPillSuccess
                }`}
              >
                {dirty
                  ? "未保存"
                  : publishedVersion > 0
                  ? `v${publishedVersion}`
                  : "草稿"}
              </span>
            </div>
            <div className={styles.sopCanvasPillBar}>
              <Button
                size="small"
                type={connectMode === "normal" ? "primary" : "default"}
                onClick={() => {
                  setConnectMode((m) => (m === "normal" ? null : "normal"));
                  setConnectSourceId(null);
                }}
              >
                → 正常连线
              </Button>
              <Button
                size="small"
                danger={connectMode === "rework"}
                onClick={() => {
                  setConnectMode((m) => (m === "rework" ? null : "rework"));
                  setConnectSourceId(null);
                }}
              >
                ↺ 失败打回线
              </Button>
              <Button
                size="small"
                type={connectMode === "cond" ? "primary" : "default"}
                onClick={() => {
                  setConnectMode((m) => (m === "cond" ? null : "cond"));
                  setConnectSourceId(null);
                }}
              >
                ◇ 条件连线
              </Button>
            </div>
          </>
        }
        topRightSlot={
          <div className={styles.sopCanvasPillBar}>
            <Button
              size="small"
              icon={<Undo2 size={13} />}
              disabled={history.past.length === 0}
              aria-label="撤销"
              onClick={() => dispatch({ type: "UNDO" })}
            />
            <Button
              size="small"
              icon={<Redo2 size={13} />}
              disabled={history.future.length === 0}
              aria-label="重做"
              onClick={() => dispatch({ type: "REDO" })}
            />
            <Button
              size="small"
              onClick={() => commitGraph(computeAutoLayout(liveGraph))}
            >
              自动排布
            </Button>
          </div>
        }
      />

      <SopStudioInspector
        name={name}
        description={description}
        graph={liveGraph}
        selectedNode={selectedNode}
        selectedEdge={selectedEdge}
        validation={validation}
        allTemplates={templates}
        currentSopId={currentSopId}
        roleOptions={roleOptions}
        saving={saving}
        onChangeMeta={(patch) => {
          if (patch.name !== undefined) setName(patch.name);
          if (patch.description !== undefined)
            setDescription(patch.description);
        }}
        onUpdateNode={(nodeId, patch) => {
          const next = cloneGraph(liveGraph);
          const idx = next.nodes.findIndex((n) => n.id === nodeId);
          if (idx >= 0) next.nodes[idx] = { ...next.nodes[idx], ...patch };
          commitGraph(next);
        }}
        onDeleteNode={(nodeId) => {
          if (liveGraph.nodes.length <= 1) return;
          const next = cloneGraph(liveGraph);
          next.nodes = next.nodes.filter((n) => n.id !== nodeId);
          next.edges = next.edges.filter(
            (e) => e.from !== nodeId && e.to !== nodeId,
          );
          commitGraph(next);
          setSelectedNodeId(next.nodes[0]?.id ?? null);
        }}
        onQuickConnect={(fromId, type) => {
          const idx = liveGraph.nodes.findIndex((n) => n.id === fromId);
          const target =
            type === "rework"
              ? liveGraph.nodes[Math.max(0, idx - 1)]
              : liveGraph.nodes[idx + 1];
          if (!target || target.id === fromId) {
            toast("没有可连接的目标节点", "warn");
            return;
          }
          connectNodes(fromId, target.id, type);
        }}
        onUpdateEdge={(edgeId, patch) => {
          const next = cloneGraph(liveGraph);
          const idx = next.edges.findIndex((e) => e.id === edgeId);
          if (idx >= 0) next.edges[idx] = { ...next.edges[idx], ...patch };
          commitGraph(next);
        }}
        onDeleteEdge={(edgeId) => {
          const next = cloneGraph(liveGraph);
          next.edges = next.edges.filter((e) => e.id !== edgeId);
          commitGraph(next);
          setSelectedEdgeId(null);
        }}
        onSave={(andLaunch) => void handleSaveAndPublish(andLaunch)}
      />
    </div>
  );
}
