import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AutoComplete, Input, Select } from "antd";
import type { AiTeamUser } from "../../../api/modules/octopBot";
import { STARTER_EXAMPLES } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

interface Props {
  projectId: string;
  projects: string[];
  onProjectChange: (value: string) => void;
  users: AiTeamUser[];
  currentUserId?: number;
  approverId: number;
  onApproverChange: (userId: number) => void;
  onPickExample: (prompt: string) => void;
}

export function NewTaskMetaFields({
  projectId,
  projects,
  onProjectChange,
  users,
  currentUserId,
  approverId,
  onApproverChange,
  onPickExample,
}: Props) {
  const { t } = useTranslation();
  const projectInputId = useId();

  return (
    <>
      <div>
        <label htmlFor={projectInputId}>
          {t("teamTaskDirectory.workspaces", "工作区")}
        </label>
        <AutoComplete
          id={projectInputId}
          style={{ width: "100%" }}
          value={projectId}
          options={projects.map((value) => ({ value }))}
          filterOption={(input, option) =>
            Boolean(
              option?.value
                .toLocaleLowerCase()
                .includes(input.toLocaleLowerCase()),
            )
          }
          onChange={onProjectChange}
          placeholder={t("teamTaskDirectory.defaultWorkspace", "默认工作区")}
        >
          <Input maxLength={120} />
        </AutoComplete>
      </div>

      {users.length > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
          }}
        >
          <Select
            size="small"
            style={{ minWidth: 260 }}
            value={approverId || users[0]?.id}
            onChange={onApproverChange}
            options={users.map((u) => {
              const uname = u.display_name || u.username;
              const isMe = u.id === currentUserId;
              return {
                value: u.id,
                label: `最终确认：${uname}（${
                  isMe ? "同事确认后我来通过" : "指定由他最终确认"
                }）`,
              };
            })}
          />
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
          点一个示例可快速填入：
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {STARTER_EXAMPLES.map((ex) => (
            <button
              key={ex.id}
              type="button"
              className={styles.miniBtn}
              onClick={() => onPickExample(ex.prompt)}
            >
              {ex.title}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
