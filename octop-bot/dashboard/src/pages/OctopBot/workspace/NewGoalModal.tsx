import { useEffect, useRef, useState } from "react";
import { Alert, AutoComplete, Modal, Select } from "antd";
import { ChevronRight, ShieldCheck, Target } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { AiTeamOverview } from "../../../api/modules/octopBot/aiTeamTypes";
import {
  controlledGoalsApi,
  type GoalIntent,
  type NewGoal,
} from "../../../api/modules/octopBot/controlledGoals";
import { apiErrorMessage } from "../../../utils/apiError";
import styles from "./ControlledGoal.module.less";

export function NewGoalModal({
  overview,
  onClose,
}: {
  overview: AiTeamOverview;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const team = overview.active_team_id || null;
  const owner = overview.current_user;
  const [intent, setIntent] = useState<GoalIntent>({
    goal: "",
    mode: "auto",
    visibility: team ? "workspace" : "private",
    agents: [],
    decision: "",
    prototype_first: false,
    independent_review: false,
    allow_delegate: false,
    independent_inputs: false,
    action_budget: 16,
    source_ids: [],
  });
  const [project, setProject] = useState("");
  const [materials, setMaterials] = useState("");
  const [criteria, setCriteria] = useState("");
  const [decider, setDecider] = useState(owner.id);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const last = useRef<{ body: string; id: string }>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const patch = (change: Partial<GoalIntent>) =>
    setIntent((old) => ({ ...old, ...change }));
  const personal = intent.visibility === "private";
  const auto = intent.mode === "auto";
  const projects = [
    ...new Set(overview.tasks.map((task) => task.project_id).filter(Boolean)),
  ];
  const sources = (overview.code_sources ?? []).filter((source) =>
    team
      ? source.team_id === team
      : !source.team_id && source.created_by === owner.id,
  );
  const missingAgent = intent.mode === "fixed" && !intent.agents.length;
  const validBudget =
    Number.isInteger(intent.action_budget) &&
    intent.action_budget >= 1 &&
    intent.action_budget <= 64;
  const valid =
    !!intent.goal.trim() &&
    project.trim().length <= 120 &&
    !missingAgent &&
    validBudget;

  async function create() {
    if (!valid || saving) return;
    const input: Omit<NewGoal, "command_id"> = {
      team_id: team,
      project_id: project.trim() || "default",
      decider_id: personal ? owner.id : decider,
      intent: {
        ...intent,
        goal: intent.goal.trim(),
        decision: intent.decision.trim(),
      },
      materials: materials.trim(),
      criteria: criteria.trim(),
    };
    const body = JSON.stringify(input);
    // Keep the same command for a manual retry after an uncertain response.
    if (last.current?.body !== body) {
      last.current = {
        body,
        id:
          crypto.randomUUID?.() ??
          crypto.getRandomValues(new Uint32Array(4)).join("-"),
      };
    }
    setSaving(true);
    setError("");
    try {
      const result = await controlledGoalsApi.create({
        ...input,
        command_id: last.current.id,
      });
      if (!result.target_id) throw new Error(t("controlledGoal.failed"));
      if (mounted.current)
        navigate("/remote?target_id=" + encodeURIComponent(result.target_id), {
          replace: true,
        });
    } catch (err) {
      setError(apiErrorMessage(err, t("controlledGoal.failed"), t));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      centered
      width={580}
      title={
        <span className={styles.title}>
          <Target size={18} />
          {t("controlledGoal.new")}
        </span>
      }
      okText={t("controlledGoal.create")}
      cancelText={t("controlledGoal.cancel")}
      okButtonProps={{ disabled: !valid }}
      confirmLoading={saving}
      closable={!saving}
      maskClosable={false}
      cancelButtonProps={{ disabled: saving }}
      onOk={create}
      onCancel={() => !saving && onClose()}
    >
      <fieldset className={styles.form} disabled={saving}>
        <label>
          {t("controlledGoal.goal")}
          <textarea
            autoFocus
            rows={3}
            maxLength={4000}
            placeholder={t("controlledGoal.example")}
            value={intent.goal}
            onChange={(e) => patch({ goal: e.target.value })}
          />
        </label>
        <div className={styles.fields}>
          <label>
            {t("controlledGoal.project")}
            <AutoComplete
              value={project}
              maxLength={120}
              disabled={saving}
              placeholder={t("teamTaskDirectory.defaultWorkspace")}
              options={projects.map((value) => ({ value }))}
              onChange={setProject}
              filterOption={(input, option) =>
                !!option?.value.toLowerCase().includes(input.toLowerCase())
              }
            />
          </label>
          <label>
            {t("controlledGoal.visibility")}
            <select
              value={intent.visibility}
              disabled={!team}
              onChange={(e) => {
                const visibility = e.target.value as GoalIntent["visibility"];
                if (visibility === "private") setDecider(owner.id);
                patch({ visibility });
              }}
            >
              {team && (
                <option value="workspace">
                  {t("controlledGoal.workspace")}
                </option>
              )}
              {team && <option value="task">{t("controlledGoal.task")}</option>}
              <option value="private">{t("controlledGoal.private")}</option>
            </select>
          </label>
        </div>
        <p className={styles.hint}>
          {team && <strong>{owner.team_name} · </strong>}
          {t("controlledGoal.scope")}
        </p>
        <details>
          <summary>
            <ChevronRight size={15} />
            {t("controlledGoal.options")}
            <span>{t("controlledGoal." + intent.mode)}</span>
          </summary>
          <div className={styles.advanced}>
            <div
              className={styles.modes}
              role="radiogroup"
              aria-label={t("controlledGoal.mode")}
            >
              {(["auto", "fixed", "hybrid"] as const).map((mode) => (
                <label key={mode}>
                  <input
                    type="radio"
                    name="workflow"
                    value={mode}
                    checked={intent.mode === mode}
                    onChange={() =>
                      patch({
                        mode,
                        agents: [],
                        allow_delegate: false,
                        independent_inputs: false,
                      })
                    }
                  />
                  {t("controlledGoal." + mode)}
                </label>
              ))}
            </div>
            {auto ? (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={intent.allow_delegate}
                  onChange={(e) =>
                    patch({
                      allow_delegate: e.target.checked,
                      independent_inputs: e.target.checked,
                    })
                  }
                />
                {t("controlledGoal.delegate")}
              </label>
            ) : (
              <label>
                {t("controlledGoal.agents")}
                <Select
                  mode="multiple"
                  maxCount={12}
                  disabled={saving}
                  placeholder={t(
                    missingAgent
                      ? "controlledGoal.required"
                      : "controlledGoal.optional",
                  )}
                  aria-label={t("controlledGoal.agents")}
                  value={intent.agents}
                  options={overview.available_roles.map((role) => ({
                    label: role.name,
                    value: role.agent_id,
                    disabled:
                      (intent.independent_review &&
                        role.agent_id === "ai-checker") ||
                      role.team_engine?.mode === "external",
                  }))}
                  onChange={(agents) => patch({ agents })}
                />
              </label>
            )}
            <div className={styles.checks}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={intent.prototype_first}
                  onChange={(e) =>
                    patch({
                      prototype_first: e.target.checked,
                      build_contract: undefined,
                    })
                  }
                />
                {t("controlledGoal.prototypeFirst")}
              </label>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={intent.independent_review}
                  disabled={intent.agents.includes("ai-checker")}
                  onChange={(e) =>
                    patch({ independent_review: e.target.checked })
                  }
                />
                {t("controlledGoal.independent")}
              </label>
            </div>
            {intent.prototype_first && (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={!!intent.build_contract}
                  onChange={(e) =>
                    patch({ build_contract: e.target.checked || undefined })
                  }
                />
                {t("controlledGoal.buildContract")}
              </label>
            )}
            <label>
              {t("controlledGoal.decision")}
              <textarea
                rows={2}
                value={intent.decision}
                maxLength={1500}
                placeholder={t("controlledGoal.decisionHint")}
                onChange={(e) => patch({ decision: e.target.value })}
              />
            </label>
            <div className={styles.fields}>
              <label>
                {t("controlledGoal.decider")}
                <select
                  value={decider}
                  disabled={personal}
                  onChange={(e) => setDecider(Number(e.target.value))}
                >
                  <option value={owner.id}>
                    {owner.display_name || owner.username}
                  </option>
                  {!personal &&
                    overview.users
                      .filter((user) => user.id !== owner.id)
                      .map((user) => (
                        <option key={user.id} value={user.id}>
                          {user.display_name || user.username}
                        </option>
                      ))}
                </select>
              </label>
              <label>
                {t("controlledGoal.budget")}
                <input
                  type="number"
                  min={1}
                  max={64}
                  step={1}
                  value={intent.action_budget || ""}
                  aria-invalid={!validBudget}
                  onChange={(e) =>
                    patch({ action_budget: Number(e.target.value) })
                  }
                />
              </label>
            </div>
            <label>
              {t("controlledGoal.materials")}
              <textarea
                rows={2}
                value={materials}
                maxLength={60000}
                onChange={(e) => setMaterials(e.target.value)}
              />
            </label>
            <label>
              {t("controlledGoal.criteria")}
              <textarea
                rows={2}
                value={criteria}
                maxLength={4000}
                onChange={(e) => setCriteria(e.target.value)}
              />
            </label>
            {sources.length > 0 && (
              <label>
                {t("controlledGoal.sources")}
                <Select
                  mode="multiple"
                  maxCount={8}
                  disabled={saving}
                  value={intent.source_ids}
                  aria-label={t("controlledGoal.sources")}
                  options={sources.map((s) => ({
                    value: s.source_id,
                    label: s.name,
                  }))}
                  onChange={(source_ids) => patch({ source_ids })}
                />
              </label>
            )}
          </div>
        </details>
        <p className={styles.notice}>
          <ShieldCheck size={16} />
          {t(
            intent.build_contract
              ? "controlledGoal.contractScope"
              : "controlledGoal.textOnly",
          )}
        </p>
      </fieldset>
      {error && <Alert type="error" message={error} showIcon />}
    </Modal>
  );
}
