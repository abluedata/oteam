import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Circle, LoaderCircle, Terminal, X } from "lucide-react";
import type { LocalSessionActivity } from "../../api/modules/localSessions";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
import type { ComponentProps } from "react";
import { stripThinkTags } from "../Chat/utils/messageContent";
import {
  presentActivity,
  type PresentedActivity,
} from "./executionActivityPresentation";
import styles from "./SessionExecutionTimeline.module.less";

type Props = {
  activities: LocalSessionActivity[];
  markdownProps?: Omit<ComponentProps<typeof LazyMarkdown>, "content">;
};

function DiffCounts({ items }: { items: LocalSessionActivity[] }) {
  const completed = items.filter((a) => a.status === "completed");
  const additions = completed.reduce((n, a) => n + (a.additions || 0), 0);
  const deletions = completed.reduce((n, a) => n + (a.deletions || 0), 0);
  return additions || deletions ? (
    <span className={styles.diff}>
      <span>+{additions}</span>
      <span>−{deletions}</span>
    </span>
  ) : null;
}

export function SessionExecutionTimeline({ activities, markdownProps }: Props) {
  const { t } = useTranslation();
  const presented = useMemo(
    () => activities.map(presentActivity),
    [activities],
  );
  const summary = (items: PresentedActivity[]) => {
    const tools = items.filter((a) => a.kind === "tool");
    const files = new Set(
      tools
        .filter((a) => a.label.action === "edit" && a.status === "completed")
        .flatMap((a) => a.files || []),
    );
    const counts: [string, number][] = [
      ["editedFiles", files.size],
      ["commands", tools.reduce((count, a) => count + a.commandCount, 0)],
      ["web", tools.filter((a) => a.category === "web").length],
      [
        "tools",
        tools.filter(
          (a) =>
            !a.commandCount &&
            a.category !== "web" &&
            !(
              a.label.action === "edit" &&
              a.status === "completed" &&
              a.files?.length
            ),
        ).length,
      ],
    ];
    return counts
      .filter(([, count]) => count > 0)
      .map(([key, count]) => t(`workspaceSessions.execution.${key}`, { count }))
      .join(t("workspaceSessions.execution.separator"));
  };
  const groups: {
    id: string;
    tools?: PresentedActivity[];
    item?: PresentedActivity;
  }[] = [];
  for (const item of presented) {
    const last = groups.at(-1);
    if (item.kind === "tool" && last?.tools) last.tools.push(item);
    else
      groups.push(
        item.kind === "tool"
          ? { id: item.id, tools: [item] }
          : { id: item.id, item },
      );
  }
  const toolItems = presented.filter((a) => a.kind === "tool");
  return (
    <div className={styles.timeline} data-testid="session-execution-timeline">
      {toolItems.length > 0 && (
        <div className={styles.total}>
          <span>
            {t("workspaceSessions.execution.steps", {
              count: activities.filter((a) => a.kind !== "text").length,
            })}{" "}
            · {summary(presented)}
          </span>
          <DiffCounts items={toolItems} />
        </div>
      )}
      {groups.map((group) =>
        group.tools ? (
          <details className={styles.toolGroup} key={group.id}>
            <summary>
              <Terminal size={12} />
              <span>{summary(group.tools)}</span>
              <DiffCounts items={group.tools} />
              {group.tools.some((a) => a.status === "running") && (
                <LoaderCircle className={styles.spinner} size={12} />
              )}
              <ChevronRight className={styles.groupChevron} size={12} />
            </summary>
            <div className={styles.steps}>
              {group.tools.map((item) => (
                <details className={styles.step} key={item.id}>
                  <summary data-testid="execution-step-summary">
                    {item.status === "failed" ? (
                      <X size={12} className={styles.failed} />
                    ) : item.status === "running" ? (
                      <LoaderCircle size={12} className={styles.spinner} />
                    ) : (
                      <Circle size={5} fill="currentColor" strokeWidth={0} />
                    )}
                    <span
                      className={styles.title}
                      title={
                        item.displayInput ||
                        item.label.target ||
                        item.input ||
                        item.title
                      }
                    >
                      {t(
                        `workspaceSessions.execution.action.${item.label.action}`,
                        { target: item.label.target || "" },
                      )}
                      {item.label.more && t("workspaceSessions.execution.more")}
                    </span>
                    <DiffCounts items={[item]} />
                    <ChevronRight size={12} />
                  </summary>
                  <div className={styles.detail}>
                    {item.status && item.status !== "unknown" && (
                      <div className={styles.status}>
                        {t(`workspaceSessions.execution.${item.status}`)}
                      </div>
                    )}
                    {item.input && (
                      <>
                        <div>{t("workspaceSessions.execution.input")}</div>
                        <pre>{item.displayInput || item.input}</pre>
                      </>
                    )}
                    {item.displayInput && item.displayInput !== item.input && (
                      <details className={styles.original}>
                        <summary>
                          {t("workspaceSessions.execution.originalCall")}
                        </summary>
                        <pre>{item.input}</pre>
                      </details>
                    )}
                    {item.files?.length ? (
                      <>
                        <div>
                          {t("workspaceSessions.execution.changedFiles")}
                        </div>
                        <pre>{item.files.join("\n")}</pre>
                      </>
                    ) : null}
                    {item.output && (
                      <>
                        <div>{t("workspaceSessions.execution.output")}</div>
                        <pre>{item.output}</pre>
                      </>
                    )}
                    {!item.input && !item.output && !item.files?.length && (
                      <span>{t("workspaceSessions.execution.noDetails")}</span>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </details>
        ) : group.item?.kind === "thinking" ? (
          <details key={group.id} className={styles.thinking}>
            <summary>{t("workspaceSessions.thinkingBlock")}</summary>
            <div>{group.item.text}</div>
          </details>
        ) : (
          <LazyMarkdown
            {...markdownProps}
            key={group.id}
            content={stripThinkTags(group.item?.text || "")}
          />
        ),
      )}
    </div>
  );
}
