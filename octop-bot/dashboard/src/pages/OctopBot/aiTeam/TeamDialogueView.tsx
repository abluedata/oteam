import { useState } from "react";
import { Button, Input, Select, Space, Tag } from "antd";
import type { AiTeamPublicMessage } from "../../../api/modules/octopBot";
import styles from "../AiTeamWorkspace.module.less";

export interface TeamDialogueViewProps {
  projectFilter: string;
  searchQuery: string;
  allProjectIds: string[];
  publicList: AiTeamPublicMessage[];
  activeTaskName?: string | null;
  attachedMsgPks?: Set<number>;
  onChangeProjectFilter: (val: string) => void;
  onChangeSearchQuery: (val: string) => void;
  onAttachCitation: (msgPk: number) => Promise<void> | void;
  onOpenCiteDrawer: (msgPk: number) => void;
}

export function TeamDialogueView({
  projectFilter,
  searchQuery,
  allProjectIds,
  publicList,
  activeTaskName,
  attachedMsgPks,
  onChangeProjectFilter,
  onChangeSearchQuery,
  onAttachCitation,
  onOpenCiteDrawer,
}: TeamDialogueViewProps) {
  const [attachingPk, setAttachingPk] = useState<number | null>(null);

  return (
    <section className={`${styles.widePane} ${styles.viewEnter}`}>
      <div className={styles.colHeader}>
        <div className={styles.colTitleGroup}>
          <div className={styles.colTitle}>团队对话 · 公开只读目录</div>
          <div className={styles.colSub}>
            同团队成员主动设为公开的记录；旁观者严格只读，不可代发或改写原要求
          </div>
        </div>
        <Space size={8} wrap>
          {activeTaskName && (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              当前目标：{activeTaskName}
            </Tag>
          )}
          <Select
            size="small"
            style={{ width: 130 }}
            value={projectFilter}
            onChange={onChangeProjectFilter}
            options={[
              { value: "all", label: "全部项目" },
              ...allProjectIds.map((pid) => ({ value: pid, label: pid })),
            ]}
          />
          <Input
            size="small"
            placeholder="搜索团队公开记录..."
            style={{ width: 220 }}
            value={searchQuery}
            onChange={(e) => onChangeSearchQuery(e.target.value)}
          />
        </Space>
      </div>
      <div className={styles.dirBody}>
        {publicList.length === 0 ? (
          <div className={styles.emptyBox}>
            当前团队暂无符合条件的公开对话记录。
          </div>
        ) : (
          publicList.map((m, idx) => (
            <div key={m.msg_pk} className={styles.pubCard}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <Space size={6}>
                  <strong>{m.owner_name}</strong>
                  <Tag color={m.is_ai_suggestion ? "default" : "blue"}>
                    {m.authority_tag}
                  </Tag>
                  <Tag>{m.project_id}</Tag>
                  <Tag color={m.observer_readonly ? "default" : "green"}>
                    {m.observer_readonly ? "🔒 旁观只读" : "我的发言"}
                  </Tag>
                </Space>
                <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  {m.citation_code} · {m.time_label}
                </span>
              </div>
              <div style={{ fontSize: 14, lineHeight: "23px" }}>{m.text}</div>
              <Space size={8}>
                {attachedMsgPks?.has(m.msg_pk) ? (
                  <Button size="small" disabled>
                    ✓ 已关联到当前任务
                  </Button>
                ) : (
                  <Button
                    size="small"
                    loading={attachingPk === m.msg_pk}
                    data-tour-target={idx === 0 ? "cite-to-task-btn" : undefined}
                    onClick={() => {
                      setAttachingPk(m.msg_pk);
                      void Promise.resolve(onAttachCitation(m.msg_pk)).finally(
                        () => setAttachingPk(null),
                      );
                    }}
                  >
                    {activeTaskName
                      ? `+ 引用到「${activeTaskName}」`
                      : "+ 引用到当前任务"}
                  </Button>
                )}
                <Button
                  size="small"
                  type="link"
                  onClick={() => onOpenCiteDrawer(m.msg_pk)}
                >
                  展开上下文溯源 ↗
                </Button>
              </Space>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
