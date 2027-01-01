import { useEffect, useState } from "react";
import { Select } from "antd";
import type { SopTemplate } from "../../../../api/modules/octopBot/sop";
import { sopSelectionValue } from "../../modals/roleEngineHelpers";

export interface SopPickerFieldProps {
  templates?: SopTemplate[];
  value: string | null;
  onChange: (next: string | null) => void;
}

function templateLabel(t: SopTemplate) {
  return `${t.name} (v${t.published_version} · ${
    (t.published_graph || t.draft).nodes.length
  } 节点)`;
}

export function SopPickerField({
  templates,
  value,
  onChange,
}: SopPickerFieldProps) {
  const published = (templates ?? []).filter(
    (t) => t.enabled && t.published_version > 0 && t.published_version_id,
  );
  const [snapshot, setSnapshot] = useState<SopTemplate>();
  const match = published.find(
    (t) => t.sop_id === value || sopSelectionValue(t) === value,
  );
  useEffect(() => {
    if (!match) return;
    setSnapshot(match);
    // 画布入口只预填模板 ID，第一次匹配时固定版本。
    if (match.sop_id === value) onChange(sopSelectionValue(match));
  }, [match, onChange, value]);
  if (!published.length && !value) return null;
  const selected =
    snapshot && sopSelectionValue(snapshot) === value ? snapshot : match;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: "var(--text-secondary)",
        }}
      >
        套用团队 SOP 画布（可选）
      </div>
      <Select
        allowClear
        aria-label="套用团队 SOP 画布"
        placeholder="普通一次性任务（或选择一条已发布的 SOP 画布）"
        value={value ?? undefined}
        labelRender={() =>
          selected ? templateLabel(selected) : "版本不可用，请重新选择"
        }
        options={published.map((t) => ({
          value: sopSelectionValue(t),
          label: templateLabel(t),
        }))}
        onChange={(next) => onChange(next ?? null)}
      />
      {selected && (
        <div
          style={{
            fontSize: 11.5,
            color: "var(--text-muted)",
            padding: "6px 10px",
            borderRadius: 8,
            background: "var(--bg-surface-2)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          流程步骤：
          {(selected.published_graph || selected.draft).nodes
            .map((n) => n.name)
            .join(" → ")}
        </div>
      )}
    </div>
  );
}
