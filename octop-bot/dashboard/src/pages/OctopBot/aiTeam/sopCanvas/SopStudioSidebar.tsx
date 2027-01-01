import { Alert, Button, Input, Select } from "antd";
import { ArrowLeft, Sparkles, Wand2 } from "lucide-react";
import type {
  SopAiEditSuggestion,
  SopNodeKind,
  SopTemplate,
} from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";
import { SOP_NODE_KIND_META } from "./sopCanvasGeometry";

export interface SopStudioSidebarProps {
  templates: SopTemplate[];
  currentSopId: string | null;
  aiPrompt: string;
  aiLoading: boolean;
  aiSuggestion: SopAiEditSuggestion | null;
  onBack: () => void;
  onSelectTemplate: (val: string) => void;
  onAddNode: (kind: SopNodeKind) => void;
  onChangeAiPrompt: (val: string) => void;
  onSubmitAiPrompt: (instruction: string) => void;
  onApplyAiSuggestion: () => void;
  onDismissAiSuggestion: () => void;
}

export function SopStudioSidebar({
  templates,
  currentSopId,
  aiPrompt,
  aiLoading,
  aiSuggestion,
  onBack,
  onSelectTemplate,
  onAddNode,
  onChangeAiPrompt,
  onSubmitAiPrompt,
  onApplyAiSuggestion,
  onDismissAiSuggestion,
}: SopStudioSidebarProps) {
  return (
    <aside className={styles.sopStudioSidebar}>
      <Button
        icon={<ArrowLeft size={14} />}
        onClick={onBack}
        style={{ alignSelf: "flex-start" }}
      >
        返回团队看板
      </Button>

      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
          当前编排的 SOP 画布
        </div>
        <Select
          aria-label="当前编排的 SOP 画布"
          style={{ width: "100%" }}
          value={currentSopId || "__new__"}
          options={[
            ...templates.map((t) => ({
              value: t.sop_id,
              label: `${t.name} (${
                t.published_version > 0 ? `v${t.published_version}` : "草稿"
              })`,
            })),
            { value: "__new__", label: "+ 新建空白 SOP 画布…" },
          ]}
          onChange={onSelectTemplate}
        />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 12, fontWeight: 600 }}>点击添加节点到画布</div>
        {Object.values(SOP_NODE_KIND_META).map((meta) => (
          <button
            key={meta.kind}
            type="button"
            className={styles.btnSecondary}
            style={{
              justifyContent: "flex-start",
              textAlign: "left",
              padding: "8px 10px",
            }}
            onClick={() => onAddNode(meta.kind)}
          >
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                + {meta.label}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                {meta.desc}
              </div>
            </div>
          </button>
        ))}
      </div>

      <div
        style={{
          padding: 10,
          borderRadius: 10,
          background: "var(--bg-surface-2)",
          border: "1px solid var(--border-default)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: 12.5,
            fontWeight: 700,
            color: "var(--accent-blue)",
          }}
        >
          <Sparkles size={14} />
          <span>小 O 增量改画布</span>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <Button
            size="small"
            loading={aiLoading}
            onClick={() =>
              onSubmitAiPrompt("签收前加一个安全审计检查并接失败回退线")
            }
          >
            + 安全审计与回退环
          </Button>
          <Button
            size="small"
            loading={aiLoading}
            onClick={() => onSubmitAiPrompt("加一个预览构建节点")}
          >
            + 预览构建节点
          </Button>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <Input
            size="small"
            value={aiPrompt}
            placeholder="例如：加一个法务复核卡点"
            onChange={(e) => onChangeAiPrompt(e.target.value)}
            onPressEnter={() => onSubmitAiPrompt(aiPrompt)}
          />
          <Button
            size="small"
            type="primary"
            icon={<Wand2 size={12} />}
            loading={aiLoading}
            onClick={() => onSubmitAiPrompt(aiPrompt)}
          >
            预览
          </Button>
        </div>

        {aiSuggestion && (
          <Alert
            type="info"
            message={aiSuggestion.summary}
            description={
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 11.5 }}>
                  {aiSuggestion.operations
                    .map((o) => `• ${o.detail}`)
                    .join("\n")}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <Button
                    size="small"
                    type="primary"
                    onClick={onApplyAiSuggestion}
                  >
                    应用变更
                  </Button>
                  <Button size="small" onClick={onDismissAiSuggestion}>
                    取消
                  </Button>
                </div>
              </div>
            }
          />
        )}
      </div>
    </aside>
  );
}
