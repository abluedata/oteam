import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useInterval, useRequest } from "ahooks";
import { Link } from "react-router-dom";
import { Alert, Button, Empty, Segmented, Spin, Typography } from "antd";
import { ArrowLeft, Bot } from "lucide-react";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import { organizationMessagesApi } from "../../../api/modules/organizationMessages";
import {
  PublishedTaskDetailDrawer,
  PublishedTaskMessagesBar,
} from "../../Chat/components/PublishedTaskMessagesBar";
import styles from "../AiTeamWorkspace.module.less";

function bucket(status: string) {
  if (status === "accepted" || status === "running") return "running";
  return status === "completed" ? "completed" : "other";
}

export function XiaoOTaskSpace({
  assistantId,
  overview,
  loadingOverview,
  focusId,
  onBack,
}: {
  assistantId?: string;
  overview: AiTeamOverview | null;
  loadingOverview: boolean;
  focusId: string | null;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState("all");
  const [detail, setDetail] = useState<string | null>(null);
  const { data, error, loading, refresh } = useRequest(
    organizationMessagesApi.personalTasks,
    {
      refreshOnWindowFocus: true,
      loadingDelay: 300,
    },
  );
  const tasks = data?.items ?? [];
  const active = tasks.some((item) =>
    ["running", "accepted", "stopping", "stop_unconfirmed"].includes(
      item.status,
    ),
  );
  useInterval(
    () => {
      if (!document.hidden && !loading) refresh();
    },
    active || error ? 4000 : undefined,
  );
  const visible = tasks.filter(
    (item) => filter === "all" || bucket(item.status) === filter,
  );
  if (focusId)
    visible.sort(
      (a, b) => Number(b.group_id === focusId) - Number(a.group_id === focusId),
    );
  const filters = [
    ["all", t("chat.publishTask.all", "全部")],
    ["running", t("remote.status.running", "执行中")],
    ["completed", t("remote.status.completed", "已完成")],
    ["other", t("chat.publishTask.other", "其他")],
  ];
  return (
    <div className={styles.root}>
      <header className={styles.stageBar}>
        <div className={styles.stageLeft}>
          <button type="button" className={styles.stageBtn} onClick={onBack}>
            <ArrowLeft size={14} />
            {t("chat.publishTask.projects", "项目任务")}
          </button>
          <Bot size={18} />
          <span className={styles.stageBrand}>
            {t("chat.publishTask.space", "小 O 任务空间")}
          </span>
        </div>
        {assistantId && (
          <Link
            className={styles.stageBtn}
            to={`/chat/${encodeURIComponent(assistantId)}`}
          >
            {t("chat.publishTask.goToAssistant", "去小 O 派活")}
          </Link>
        )}
      </header>
      <section style={{ overflow: "auto", flex: 1, paddingBlock: 20 }}>
        <div
          style={{
            width: "100%",
            maxWidth: 820,
            padding: "0 16px",
            margin: "0 auto 16px",
          }}
        >
          <Typography.Paragraph type="secondary">
            {t(
              "chat.publishTask.spaceHint",
              "仅自己可见。在小 O 私聊中发送「派活：…」，执行时可在任务卡中补充要求。",
            )}
          </Typography.Paragraph>
          <Segmented
            value={filter}
            onChange={setFilter}
            options={filters.map(([value, label]) => ({
              value,
              label:
                label +
                " " +
                (value === "all"
                  ? tasks.length
                  : tasks.filter((item) => bucket(item.status) === value)
                      .length),
            }))}
          />
        </div>
        {error ? (
          <Alert
            type="error"
            showIcon
            message={t("chat.publishTask.spaceError", "暂时无法读取小 O 任务")}
            action={
              <Button onClick={refresh}>
                {t("chat.publishTask.refresh", "刷新状态")}
              </Button>
            }
          />
        ) : !data ? (
          <div style={{ textAlign: "center" }}>
            <Spin />
          </div>
        ) : !visible.length ? (
          <Empty
            description={t("chat.publishTask.empty", "暂无符合条件的任务")}
          >
            <Button onClick={refresh} loading={loading}>
              {t("chat.publishTask.refresh", "刷新状态")}
            </Button>
          </Empty>
        ) : (
          <PublishedTaskMessagesBar
            items={visible}
            loading={loading}
            personalSpace
            onRefresh={refresh}
            onOpenDetail={setDetail}
          />
        )}
      </section>
      <PublishedTaskDetailDrawer
        groupId={detail}
        overview={overview}
        loading={loadingOverview}
        onClose={() => {
          setDetail(null);
          refresh();
        }}
      />
    </div>
  );
}
