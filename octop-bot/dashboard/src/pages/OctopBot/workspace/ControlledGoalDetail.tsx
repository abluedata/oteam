import { TaskMarkdown } from "../../Chat/components/TaskMarkdown";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Popconfirm, Spin } from "antd";
import {
  ArrowLeft,
  ChevronRight,
  MessageSquareText,
  ShieldCheck,
  Target,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AiTeamOverview } from "../../../api/modules/octopBot/aiTeamTypes";
import {
  controlledGoalsApi,
  type ControlledGoal,
} from "../../../api/modules/octopBot/controlledGoals";
import { apiErrorMessage } from "../../../utils/apiError";
import { personalExecutionStage } from "../../../utils/personalExecutionStage";
import {
  hasExpertThread,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import { useChatToolDock } from "../../Chat/ChatToolDockContext";
import { stepStatusTone } from "../../Chat/components/personalStepHelpers";
import { CompactGoalGovernance } from "./CompactGoalGovernance";
import { GoalExecutionSteps, GoalOutcome } from "./GoalExecutionSteps";
import { GoalContract } from "./GoalContract";
import { GoalInbox } from "./GoalInbox";
import { GoalRepoGrantsPanel } from "./GoalRepoGrantsPanel";
import { GoalRunControlHost } from "./GoalRunControls";
import styles from "./ControlledGoal.module.less";

export function ControlledGoalDetail({
  groupId,
  overview,
  onBack,
  liveTask,
  focusStepId,
  inDrawer = false,
  compactGovernance = false,
  onOpenThread,
}: {
  groupId: string;
  overview: AiTeamOverview;
  onBack?: () => void;
  liveTask?: LinkedTaskMessage | null;
  focusStepId?: string | null;
  inDrawer?: boolean;
  compactGovernance?: boolean;
  onOpenThread?: () => void;
}) {
  const { t } = useTranslation();
  const dock = useChatToolDock();
  const [goal, setGoal] = useState<ControlledGoal>();
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<unknown>();
  const [revoking, setRevoking] = useState(false);
  useEffect(() => {
    let active = true;
    setError(undefined);
    setGoal(undefined);
    void controlledGoalsApi.read(groupId).then(
      (result) => {
        if (active) setGoal(result);
      },
      (reason) => {
        if (active) setError(reason);
      },
    );
    const refresh = () => {
      if (!document.hidden) setReload((value) => value + 1);
    };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [groupId, reload]);

  async function revoke() {
    setRevoking(true);
    try {
      await controlledGoalsApi.revoke(groupId);
      setGoal((previous) => previous && { ...previous, revoked: true });
    } catch (reason) {
      setGoal(undefined);
      setError(reason);
    } finally {
      setRevoking(false);
    }
  }

  const userName = (id: number) => {
    const user = overview.users.find((u) => u.id === id);
    return user?.display_name || user?.username || "#" + id;
  };
  const plan = goal?.plan;
  const agentName = (id: string) =>
    plan?.experts?.find((expert) => expert.agent_id === id)?.name ||
    overview.available_roles.find((role) => role.agent_id === id)?.name ||
    id;
  const task =
    overview.tasks.find((item) => item.group_id === groupId) ?? overview.group;
  const controlsAnchor = useRef<HTMLDivElement>(null);
  const focusControls = () =>
    controlsAnchor.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "center",
    });

  const [expanded, setExpanded] = useState(false);
  const [more, setMore] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const revoked = !!(goal?.revoked || liveTask?.revoked);
  const live = revoked ? null : liveTask;
  const steps = live?.execution_steps;
  const expertThreadSteps = (steps ?? []).filter(hasExpertThread);
  const expertThreadStep =
    expertThreadSteps.find((step) => step.node === focusStepId) ??
    expertThreadSteps[0];
  const openExpertSessionRight = () => {
    if (!expertThreadStep || !live || !dock?.openExpertTab) return;
    onOpenThread?.();
    dock.openExpertTab({
      agentId: expertThreadStep.agent,
      linkId: live.link_id,
      node: expertThreadStep.node,
      sessionId: expertThreadStep.session_id,
      name: expertThreadStep.expert_name,
    });
  };
  const hasSteps = !!steps?.length;
  const focused = steps?.some((s) => s.node === focusStepId) || !hasSteps;
  useEffect(() => {
    if (goal && focusStepId && focused)
      body.current
        ?.querySelector('[data-focused="true"]')
        ?.scrollIntoView?.({ block: "center" });
  }, [focusStepId, goal, focused, hasSteps]);
  const personal = plan?.personal_chat;
  const slimPersonal = Boolean(compactGovernance && personal);
  const single = personal && plan.strategy === "single";
  const workspace = live?.workspace_name || plan?.workspace_grant?.name;
  const autoOpen = !personal && !!live?.pending?.some((p) => p.can_act);
  const inbox = goal && (
    <GoalInbox
      key={String(revoked) + String(autoOpen)}
      groupId={groupId}
      workspaceId={goal.workspace_id}
      userId={overview.current_user.id}
      ownerId={goal.owner_id}
      onControl={focusControls}
      embedded={personal}
      defaultOpen={autoOpen}
    />
  );
  const mode = !plan
    ? ""
    : single
    ? t("chat.publishTask.execution.single", "独立执行")
    : t("controlledGoal." + plan.intent.mode);
  const visibility = plan ? t("controlledGoal." + plan.visibility) : "";

  return (
    <GoalRunControlHost
      groupId={groupId}
      userId={overview.current_user.id}
      enabled={Boolean(goal && !revoked)}
      revoked={revoked}
      showDecisions={!slimPersonal}
      liveTask={liveTask}
    >
      {({ body: runControlsBody, footerActions }) => (
        <section className={styles.detail} data-drawer={inDrawer}>
          <div ref={body} className={styles.inner}>
            {onBack && (
              <Button
                type="text"
                icon={<ArrowLeft size={15} />}
                onClick={onBack}
              >
                {t("teamTaskDirectory.board")}
              </Button>
            )}
            {error ? (
              <Alert
                type="error"
                showIcon
                message={apiErrorMessage(error, t("controlledGoal.failed"), t)}
                action={
                  <Button onClick={() => setReload((n) => n + 1)}>
                    {t("octopBot.retry")}
                  </Button>
                }
              />
            ) : goal && plan ? (
              slimPersonal ? (
                <CompactGoalGovernance
                  groupId={groupId}
                  goal={goal}
                  overview={overview}
                  liveTask={liveTask}
                  focusStepId={focusStepId}
                  mode={mode}
                  visibility={visibility}
                  workspace={workspace}
                  revoked={revoked}
                  onControl={focusControls}
                  onOpenThread={onOpenThread}
                />
              ) : (
                <>
                  <div className={styles.title}>
                    <span className={styles.badge}>
                      <Target size={14} />
                      {personal
                        ? t("chat.publishTask.personal")
                        : t("controlledGoal.title")}
                    </span>
                    {liveTask && (
                      <span
                        className={styles.badge}
                        data-tone={
                          live?.workspace_conflicts?.length
                            ? "warning"
                            : stepStatusTone(liveTask.status)
                        }
                      >
                        {live?.workspace_conflicts?.length
                          ? t("workspaceDelegation.conflicts", "合并有冲突")
                          : t("remote.status." + liveTask.status)}
                      </span>
                    )}
                    {single && <span className={styles.badge}>{mode}</span>}
                    {personal
                      ? workspace &&
                        !revoked &&
                        t("workspaceDelegation.copy", { name: workspace })
                      : goal.project_id === "default"
                      ? t("teamTaskDirectory.defaultWorkspace")
                      : goal.project_id}
                  </div>
                  <div
                    className={
                      !expanded && plan.intent.goal.length > 120
                        ? styles.clamped
                        : undefined
                    }
                  >
                    <TaskMarkdown>{plan.intent.goal}</TaskMarkdown>
                  </div>
                  {plan.intent.goal.length > 120 && (
                    <button
                      type="button"
                      className={styles.toggle}
                      aria-expanded={expanded}
                      onClick={() => setExpanded(!expanded)}
                    >
                      {expanded
                        ? t("chat.publishTask.execution.collapse", "收起")
                        : t(
                            "chat.publishTask.execution.expandGoal",
                            "展开完整目标",
                          )}
                    </button>
                  )}
                  {!personal && (
                    <div className={styles.meta}>
                      {t("controlledGoal.owner")} {userName(goal.owner_id)} ·{" "}
                      {t("chat.publishTask.execution.decider", "决策人")}{" "}
                      {userName(plan.decider)} ·{" "}
                      {t("chat.publishTask.execution.visibility", "可见范围")}{" "}
                      {visibility}
                    </div>
                  )}
                  {live && <GoalOutcome task={live} hideResult={inDrawer} />}
                  <div ref={controlsAnchor}>{runControlsBody}</div>
                  <h3>
                    {steps?.length
                      ? t("chat.publishTask.execution.progress", "执行进度")
                      : t("controlledGoal.plan")}
                    {!!steps?.length && (
                      <small>
                        {steps.filter((s) => s.status === "completed").length} /{" "}
                        {steps.length}
                      </small>
                    )}
                  </h3>
                  <p className={styles.notice}>
                    <ShieldCheck size={16} />
                    {t(
                      plan.workspace_grant
                        ? revoked
                          ? "controlledGoal.revoked"
                          : "chat.publishTask.execution.breakdownHint"
                        : plan.intent.build_contract
                        ? "controlledGoal.buildContract"
                        : "controlledGoal.textOnly",
                    )}
                  </p>

                  {steps?.length ? (
                    <GoalExecutionSteps
                      steps={steps}
                      linkId={live?.link_id}
                      strategy={live?.strategy ?? plan.strategy}
                      focusStepId={focusStepId}
                      onOpenThread={onOpenThread}
                    />
                  ) : (
                    <ol className={styles.timeline}>
                      {plan.nodes
                        .flatMap((node) =>
                          node.children.length ? node.children : [node],
                        )
                        .map((node, i) => (
                          <li
                            key={node.node_id}
                            data-focused={
                              !revoked &&
                              (node.node_id === focusStepId ||
                                (node.kind === "Human" &&
                                  node.action === focusStepId))
                            }
                          >
                            <span className={styles.marker}>{i + 1}</span>
                            <div className={styles.stepHead}>
                              <strong>
                                {personal && node.action === "draft"
                                  ? personalExecutionStage(node.node_id, t) ??
                                    t("chat.publishTask.execution.execute")
                                  : t(
                                      "controlledGoal.actions." + node.action,
                                      node.action,
                                    )}
                              </strong>
                              {node.agent && (
                                <span>{agentName(node.agent)}</span>
                              )}
                              {node.kind === "Human" && (
                                <span>
                                  {userName(
                                    node.action === "execution"
                                      ? goal.owner_id
                                      : plan.decider,
                                  )}
                                </span>
                              )}
                              {node.kind === "Human" ? (
                                <span
                                  className={styles.badge}
                                  data-tone="warning"
                                >
                                  {t(
                                    "chat.publishTask.execution.human",
                                    "人工",
                                  )}
                                </span>
                              ) : (
                                node.kind === "Agent" && (
                                  <span className={styles.badge}>AI</span>
                                )
                              )}
                            </div>
                            {node.action === "decision" && (
                              <TaskMarkdown>
                                {plan.intent.decision ?? ""}
                              </TaskMarkdown>
                            )}
                          </li>
                        ))}
                    </ol>
                  )}
                  {plan.intent.source_ids.length > 0 && (
                    <GoalRepoGrantsPanel
                      groupId={groupId}
                      isOwner={goal.owner_id === overview.current_user.id}
                      canDecide={
                        goal.owner_id === overview.current_user.id ||
                        plan.decider === overview.current_user.id
                      }
                      goalRevoked={revoked}
                    />
                  )}
                  {plan.intent.build_contract && (
                    <GoalContract
                      groupId={groupId}
                      owner={goal.owner_id === overview.current_user.id}
                      completed={
                        task?.group_id === groupId &&
                        task.pipeline_stage === "approved"
                      }
                      revoked={revoked}
                    />
                  )}

                  {!personal && inbox}
                  <details
                    className={styles.inbox}
                    open={more}
                    onToggle={(e) => setMore(e.currentTarget.open)}
                  >
                    <summary>
                      <ChevronRight size={14} />
                      {t(
                        "chat.publishTask.execution.records",
                        "更多信息与记录",
                      )}
                      <small>
                        {personal && visibility + " · "}
                        {mode} ·{" "}
                        {t("chat.publishTask.execution.budget", "上限 {{n}}", {
                          n: plan.intent.action_budget,
                        })}
                      </small>
                    </summary>
                    {more && (
                      <>
                        <dl>
                          {personal && (
                            <>
                              <div>
                                <dt>{t("controlledGoal.visibility")}</dt>
                                <dd>{visibility}</dd>
                              </div>
                              <div>
                                <dt>{t("controlledGoal.owner")}</dt>
                                <dd>{userName(goal.owner_id)}</dd>
                              </div>
                              <div>
                                <dt>{t("controlledGoal.decider")}</dt>
                                <dd>{userName(plan.decider)}</dd>
                              </div>
                            </>
                          )}
                          <div>
                            <dt>{t("controlledGoal.mode")}</dt>
                            <dd>{mode}</dd>
                          </div>
                          <div>
                            <dt>{t("controlledGoal.limit")}</dt>
                            <dd>{plan.intent.action_budget}</dd>
                          </div>
                          {plan.intent.source_ids.length > 0 && (
                            <div>
                              <dt>{t("controlledGoal.sources")}</dt>
                              <dd>
                                {plan.intent.source_ids
                                  .map(
                                    (id) =>
                                      overview.code_sources?.find(
                                        (source) => source.source_id === id,
                                      )?.name || id,
                                  )
                                  .join(" · ")}
                              </dd>
                            </div>
                          )}
                        </dl>
                        {personal && inbox}
                      </>
                    )}
                  </details>
                </>
              )
            ) : (
              <Spin />
            )}
          </div>
          {goal &&
            (footerActions ||
              (slimPersonal && expertThreadStep && dock?.openExpertTab) ||
              revoked ||
              goal.owner_id === overview.current_user.id) && (
              <div className={styles.footer}>
                <div>
                  {footerActions ??
                    (slimPersonal &&
                      expertThreadStep &&
                      dock?.openExpertTab && (
                        <Button
                          size="small"
                          icon={<MessageSquareText size={14} />}
                          onClick={openExpertSessionRight}
                        >
                          {t("handoffPane.openExpert", "在专家会话中打开")}
                        </Button>
                      ))}
                </div>
                {revoked ? (
                  <span role="status">{t("controlledGoal.revoked")}</span>
                ) : (
                  goal.owner_id === overview.current_user.id && (
                    <Popconfirm
                      title={t("controlledGoal.confirmRevoke")}
                      description={t("controlledGoal.revokeHint")}
                      okButtonProps={{ danger: true }}
                      okText={t("controlledGoal.confirm")}
                      cancelText={t("controlledGoal.cancel")}
                      onConfirm={revoke}
                    >
                      <Button type="text" danger loading={revoking}>
                        {t("controlledGoal.revoke")}
                      </Button>
                    </Popconfirm>
                  )
                )}
              </div>
            )}
        </section>
      )}
    </GoalRunControlHost>
  );
}
