import { useEffect, useState } from "react";
import { Alert, Button, Popconfirm, Spin } from "antd";
import { ArrowLeft, ArrowUpRight, ShieldCheck, Target } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { AiTeamOverview } from "../../../api/modules/octopBot/aiTeamTypes";
import {
  controlledGoalsApi,
  type ControlledGoal,
} from "../../../api/modules/octopBot/controlledGoals";
import { apiErrorMessage } from "../../../utils/apiError";
import { personalExecutionStage } from "../../../utils/personalExecutionStage";
import { GoalContract } from "./GoalContract";
import { GoalInbox } from "./GoalInbox";
import { GoalRepoGrantsPanel } from "./GoalRepoGrantsPanel";
import styles from "./ControlledGoal.module.less";

export function ControlledGoalDetail({
  groupId,
  overview,
  onBack,
}: {
  groupId: string;
  overview: AiTeamOverview;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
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
  const onControl = () =>
    navigate("/remote?target_id=" + encodeURIComponent(groupId));

  return (
    <section className={styles.detail}>
      <div className={styles.inner}>
        {onBack && (
          <Button type="text" icon={<ArrowLeft size={15} />} onClick={onBack}>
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
          <>
            <div className={styles.title}>
              <Target size={17} />
              {plan.personal_chat
                ? t("chat.publishTask.personal")
                : t("controlledGoal.title")}
              {plan.personal_chat ? (
                plan.workspace_grant &&
                !goal.revoked && (
                  <span>
                    {t("workspaceDelegation.copy", {
                      name: plan.workspace_grant.name,
                    })}
                  </span>
                )
              ) : (
                <span>
                  {goal.project_id === "default"
                    ? t("teamTaskDirectory.defaultWorkspace")
                    : goal.project_id}
                </span>
              )}
            </div>
            <h2>{plan.intent.goal}</h2>
            <div className={styles.actions}>
              <Button
                type="primary"
                icon={<ArrowUpRight size={16} />}
                onClick={onControl}
              >
                {t("controlledGoal.control")}
              </Button>
              {goal.revoked ? (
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
            <dl>
              <div>
                <dt>{t("controlledGoal.visibility")}</dt>
                <dd>{t("controlledGoal." + plan.visibility)}</dd>
              </div>
              <div>
                <dt>{t("controlledGoal.owner")}</dt>
                <dd>{userName(goal.owner_id)}</dd>
              </div>
              <div>
                <dt>{t("controlledGoal.decider")}</dt>
                <dd>{userName(plan.decider)}</dd>
              </div>
              <div>
                <dt>{t("controlledGoal.mode")}</dt>
                <dd>{t("controlledGoal." + plan.intent.mode)}</dd>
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
            <GoalInbox
              key={String(goal.revoked)}
              groupId={groupId}
              workspaceId={goal.workspace_id}
              userId={overview.current_user.id}
              ownerId={goal.owner_id}
              onControl={onControl}
            />
            {plan.intent.source_ids.length > 0 && (
              <GoalRepoGrantsPanel
                groupId={groupId}
                isOwner={goal.owner_id === overview.current_user.id}
                canDecide={
                  goal.owner_id === overview.current_user.id ||
                  plan.decider === overview.current_user.id
                }
                goalRevoked={goal.revoked}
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
                revoked={goal.revoked}
              />
            )}
            <h3>{t("controlledGoal.plan")}</h3>
            <p className={styles.notice}>
              <ShieldCheck size={16} />
              {t(
                plan.workspace_grant
                  ? goal.revoked
                    ? "controlledGoal.revoked"
                    : "chat.publishTask.execution.breakdownHint"
                  : plan.intent.build_contract
                  ? "controlledGoal.buildContract"
                  : "controlledGoal.textOnly",
              )}
            </p>
            <ol>
              {plan.nodes
                .flatMap((node) =>
                  node.children.length ? node.children : [node],
                )
                .map((node) => (
                  <li key={node.node_id}>
                    <strong>
                      {plan.personal_chat && node.action === "draft"
                        ? personalExecutionStage(node.node_id, t) ??
                          t("chat.publishTask.execution.execute")
                        : t(
                            "controlledGoal.actions." + node.action,
                            node.action,
                          )}
                    </strong>
                    {node.agent && <span>{agentName(node.agent)}</span>}
                    {node.kind === "Human" && (
                      <span>
                        {userName(
                          node.action === "execution"
                            ? goal.owner_id
                            : plan.decider,
                        )}
                      </span>
                    )}
                    {node.action === "decision" && (
                      <p>{plan.intent.decision}</p>
                    )}
                  </li>
                ))}
            </ol>
          </>
        ) : (
          <Spin />
        )}
      </div>
    </section>
  );
}
