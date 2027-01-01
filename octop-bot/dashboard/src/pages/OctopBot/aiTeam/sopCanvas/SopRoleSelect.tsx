import { Select } from "antd";
import type { AiTeamAvailableRole } from "../../../../api/modules/octopBot/aiTeamTypes";
import type { SopNode } from "../../../../api/modules/octopBot/sop";

export type SopRoleOption = Pick<AiTeamAvailableRole, "agent_id" | "name">;
export type SopRole = Pick<SopNode, "agent_id" | "role">;

export function SopRoleSelect({
  roleOptions,
  value,
  kind,
  onChange,
}: {
  roleOptions: SopRoleOption[];
  value: SopRole;
  kind: SopNode["kind"];
  onChange: (next: SopRole) => void;
}) {
  const titles = new Set([
    "工程专家",
    "测试专家",
    "数据专家",
    "合同专家",
    "安全审计专家",
    ...(kind === "agent" ? [] : ["系统校验", "负责人", "子流程"]),
    value.role,
  ]);
  const options = roleOptions.map(({ name, agent_id }) => ({
    value: "id:" + agent_id,
    label: name,
    role: name,
    agent_id: kind === "agent" ? agent_id : "",
  }));
  for (const role of titles) {
    if (role && !roleOptions.some((r) => r.name === role)) {
      options.push({ value: "title:" + role, label: role, role, agent_id: "" });
    }
  }
  return (
    <Select
      aria-label="负责专家"
      style={{ width: "100%" }}
      value={value.agent_id ? "id:" + value.agent_id : "title:" + value.role}
      labelRender={() => value.role}
      options={options}
      onChange={(key) => {
        const chosen = options.find((o) => o.value === key);
        if (chosen) onChange({ role: chosen.role, agent_id: chosen.agent_id });
      }}
    />
  );
}
