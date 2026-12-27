import { useEffect, useRef, useState } from "react";
import { Button, Segmented, Spin } from "antd";
import { Maximize2, Minimize2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AiTeamOverview } from "../../../api/modules/octopBot";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import {
  GoalExecutionSteps,
  GoalOutcome,
} from "../../OctopBot/workspace/GoalExecutionSteps";
import { ControlledGoalDetail } from "../../OctopBot/workspace/ControlledGoalDetail";
import { TaskMarkdown } from "./TaskMarkdown";
import styles from "./TaskPanel.module.less";

export function TaskPanel({
  groupId,
  task,
  focusStepId,
  overview,
  loading,
  onClose,
  showResult = false,
  onResultChange,
}: {
  groupId: string;
  task?: LinkedTaskMessage | null;
  focusStepId?: string | null;
  overview: AiTeamOverview | null;
  loading: boolean;
  onClose: () => void;
  showResult?: boolean;
  onResultChange?: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState(showResult);
  const report = !task?.revoked && task?.result_excerpt;
  const showing = !!report && (onResultChange ? showResult : result);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    setResult(showResult);
  }, [showResult, focusStepId]);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  const progress = t("chat.publishTask.execution.progress", "执行进度");
  const toggle = t(
    expanded ? "chat.publishTask.restorePanel" : "chat.publishTask.expandPanel",
    expanded ? "恢复并排" : "展开详情",
  );
  return (
    <aside
      tabIndex={-1}
      ref={panel}
      className={styles.panel}
      data-expanded={expanded}
      aria-label={t("chat.publishTask.drawerTitle", "任务详情")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          if (expanded) setExpanded(false);
          else onClose();
        }
      }}
    >
      <header>
        {report ? (
          <Segmented
            value={showing ? "result" : "progress"}
            onChange={(value) =>
              (onResultChange ?? setResult)(value === "result")
            }
            options={[
              { label: progress, value: "progress" },
              {
                label: t("chat.publishTask.resultLabel", "交付结果"),
                value: "result",
              },
            ]}
          />
        ) : (
          <strong>{progress}</strong>
        )}
        <Button
          className={styles.expand}
          title={toggle}
          aria-label={toggle}
          type="text"
          onClick={() => setExpanded(!expanded)}
          icon={expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        />
        <Button
          type="text"
          aria-label={t("common.close", "关闭")}
          title={t("common.close", "关闭")}
          icon={<X size={18} />}
          onClick={onClose}
        />
      </header>
      {showing && (
        <div className={styles.report}>
          <TaskMarkdown>{report}</TaskMarkdown>
        </div>
      )}
      <div className={styles.body} hidden={showing}>
        {task?.archived_at && !task.revoked ? (
          <section className={styles.report}>
            <strong>{task.title}</strong>
            <p>
              {t("mira.archivedReadOnly", "已归档，请从任务队列恢复后再继续。")}
            </p>
            {task.request_text && task.request_text !== task.title && (
              <p>{task.request_text}</p>
            )}
            <GoalExecutionSteps
              steps={task.execution_steps ?? []}
              strategy={task.strategy}
              linkId={task.link_id}
              focusStepId={focusStepId}
              onOpenThread={onClose}
            />
            <GoalOutcome task={task} hideResult />
          </section>
        ) : overview ? (
          <ControlledGoalDetail
            inDrawer
            liveTask={task}
            focusStepId={focusStepId}
            onOpenThread={onClose}
            groupId={groupId}
            overview={overview}
          />
        ) : loading ? (
          <Spin />
        ) : (
          t("controlledGoal.failed")
        )}
      </div>
    </aside>
  );
}
