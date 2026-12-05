import { useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Tag,
} from "antd";
import { Plus, Search, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  octopBotApi,
  type BotGroup,
  type GoalCheckKind,
  type GoalDeliverable,
  type GoalFileKind,
  type GoalTask,
  type GroupGoal,
  type WorkspaceBot,
} from "../../api/modules/octopBot";
import { apiErrorMessage } from "../../utils/apiError";
import { isBotOnlyDesktop } from "../../utils/desktopBridge";
import { GroupChannels } from "./GroupChannels";
import { BotCharacter } from "./BotCharacter";
import createStyles from "./createForms.module.less";
import styles from "./index.module.less";

type GroupFields = Omit<BotGroup, "group_id">;

export interface GroupSeed {
  name?: string;
  memberIds: string[];
  replyMode?: BotGroup["reply_mode"];
}

export function canInviteBot(bot: WorkspaceBot) {
  return bot.can_join_group ?? !bot.is_private;
}

interface MemberOption {
  value: string;
  label: string;
  role: string;
  bot: WorkspaceBot;
  duplicate: boolean;
}

function MemberIdentity({
  option,
  admin,
}: {
  option: MemberOption;
  admin?: boolean;
}) {
  return (
    <span className={createStyles.identity}>
      <BotCharacter bot={option.bot} size={28} admin={admin} />
      <span className={createStyles.memberText}>
        <span>
          {option.label}
          {option.duplicate && <small> · {option.value}</small>}
        </span>
        <small title={option.role}>{option.role}</small>
      </span>
    </span>
  );
}

function matchesMember(query: string, option: MemberOption) {
  const needle = query.trim().toLocaleLowerCase();
  return [option.label, option.role, option.value].some((text) =>
    text.toLocaleLowerCase().includes(needle),
  );
}

function MemberList({
  value = [],
  onChange,
  options,
  admin,
  disabled,
  id,
}: {
  value?: string[];
  onChange?: (value: string[]) => void;
  options: MemberOption[];
  admin?: string;
  disabled: boolean;
  id?: string;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const adminOption = options.find((option) => option.value === admin);
  const matches = options.filter((option) => matchesMember(search, option));
  const results = adminOption
    ? [adminOption, ...matches.filter((option) => option !== adminOption)]
    : matches;
  const selected = new Set(value);
  if (admin) selected.add(admin);
  return (
    <div className={createStyles.members}>
      <div className={createStyles.searchRow}>
        <Input
          allowClear
          id={id}
          prefix={<Search size={15} />}
          value={search}
          disabled={disabled}
          placeholder={t("botForms.searchMembers")}
          aria-label={t("botForms.searchMembers")}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span>{t("botForms.selected", { count: selected.size })}</span>
      </div>
      <div
        className={createStyles.roster}
        role="group"
        aria-label={t("octopBot.members")}
      >
        {results.map((option) => {
          const isAdmin = option.value === admin;
          return (
            <Checkbox
              key={option.value}
              checked={selected.has(option.value)}
              disabled={disabled || isAdmin}
              onChange={(e) =>
                onChange?.(
                  e.target.checked
                    ? [...selected, option.value]
                    : [...selected].filter((id) => id !== option.value),
                )
              }
            >
              <MemberIdentity option={option} admin={isAdmin} />
              {isAdmin && (
                <span className={createStyles.admin}>
                  {t("octopBot.admin")}
                </span>
              )}
            </Checkbox>
          );
        })}
        {!matches.length && (
          <div role="status" className={createStyles.empty}>
            {t("botForms.noMembers")}
          </div>
        )}
      </div>
    </div>
  );
}

export function GroupForm({
  bots,
  group,
  chiefId,
  seed,
  onClose,
  onSaved,
}: {
  bots: WorkspaceBot[];
  group?: BotGroup;
  chiefId: string;
  seed?: GroupSeed;
  onClose: () => void;
  onSaved: (group: BotGroup) => void;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [form] = Form.useForm<GroupFields>();
  const submitting = useRef(false);
  const admin = Form.useWatch("admin_id", form);
  const eligible = bots.filter(canInviteBot);
  const eligibleIds = new Set(eligible.map((bot) => bot.agent_id));
  const invited = [...new Set(seed?.memberIds)].filter((id) =>
    eligibleIds.has(id),
  );
  const firstAdmin = seed ? invited[0] : chiefId;
  const counts = new Map<string, number>();
  const nameKey = (name: string) => name.trim().toLocaleLowerCase();
  for (const { name } of eligible)
    counts.set(nameKey(name), (counts.get(nameKey(name)) ?? 0) + 1);
  const options: MemberOption[] = eligible.map((bot) => ({
    label: bot.name,
    value: bot.agent_id,
    bot,
    role:
      bot.description?.trim() ||
      t(bot.is_main ? "botDirectory.coordinator" : "botDirectory.teammate"),
    duplicate: (counts.get(nameKey(bot.name)) ?? 0) > 1,
  }));
  const save = async (values: GroupFields) => {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    const body = {
      ...values,
      name: values.name.trim(),
      member_ids: [...new Set([values.admin_id, ...(values.member_ids ?? [])])],
    };
    try {
      onSaved(
        group
          ? await octopBotApi.updateGroup(group.group_id, body)
          : await octopBotApi.createGroup(body),
      );
    } catch (e) {
      setError(apiErrorMessage(e, t("octopBot.failed"), t));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      centered
      width={540}
      className={createStyles.dialog}
      title={t(group ? "octopBot.groupSettings" : "octopBot.newGroup")}
      okText={t(group ? "octopBot.save" : "common.create")}
      onOk={() => form.submit()}
      confirmLoading={saving}
      onCancel={saving ? undefined : onClose}
      closable={!saving}
      maskClosable={!saving}
      cancelButtonProps={{ disabled: saving }}
    >
      <Form
        form={form}
        layout="vertical"
        disabled={saving}
        onFinish={(values) => void save(values)}
        initialValues={
          group
            ? {
                ...group,
                member_ids: [...new Set([group.admin_id, ...group.member_ids])],
              }
            : {
                name: seed?.name?.slice(0, 120),
                admin_id: firstAdmin,
                member_ids: seed ? invited : chiefId ? [chiefId] : [],
                reply_mode: seed?.replyMode ?? "admin_first",
              }
        }
      >
        <Form.Item
          name="name"
          label={t("octopBot.name")}
          rules={[{ required: true, whitespace: true }]}
        >
          <Input maxLength={120} autoFocus />
        </Form.Item>
        <Form.Item
          name="admin_id"
          label={t("octopBot.admin")}
          rules={[{ required: true }]}
        >
          <Select
            showSearch
            options={options}
            filterOption={(q, opt) => !!opt && matchesMember(q, opt)}
            optionRender={(opt) => <MemberIdentity option={opt.data} />}
            labelRender={(opt) => {
              const member = options.find((item) => item.value === opt.value);
              return member?.duplicate
                ? `${member.label} · ${member.value}`
                : opt.label;
            }}
            onChange={(id: string) => {
              const members: string[] = form.getFieldValue("member_ids") ?? [];
              if (!members.includes(id))
                form.setFieldValue("member_ids", [...members, id]);
            }}
          />
        </Form.Item>
        <Form.Item
          name="member_ids"
          label={t("octopBot.members")}
          rules={[
            { type: "array", max: 64, message: t("botForms.memberLimit") },
          ]}
        >
          <MemberList options={options} admin={admin} disabled={saving} />
        </Form.Item>
        <Form.Item name="reply_mode" label={t("octopBot.replyMode")}>
          <Select
            options={["admin_first", "all_members"].map((value) => ({
              value,
              label: t("octopBot." + value),
            }))}
          />
        </Form.Item>
        {group && (
          <Form.Item
            name="max_hops"
            label={t("botGroupChat.maxHops")}
            extra={t("botGroupChat.maxHopsHelp")}
          >
            <InputNumber min={1} max={10} precision={0} />
          </Form.Item>
        )}
        {error && <Alert type="error" showIcon message={error} />}
      </Form>
      {group && !isBotOnlyDesktop() && (
        <GroupChannels key={group.group_id} groupId={group.group_id} />
      )}
    </Modal>
  );
}

let goalKeys = 0;
/** A short key for a new stage, task, file or check (the server only needs uniqueness). */
const newKey = (prefix: string) =>
  prefix + Date.now().toString(36).slice(-4) + (goalKeys++).toString(36);

const FILE_KINDS: GoalFileKind[] = ["md", "docx", "xlsx", "pptx", "csv", "any"];
const CHECK_KINDS: GoalCheckKind[] = [
  "exists",
  "opens",
  "sections",
  "table_columns",
  "manual",
  "review",
];
const EDITABLE = new Set<GroupGoal["status"]>([
  "draft",
  "paused",
  "waiting_user",
]);

function newTask(): GoalTask {
  return {
    id: newKey("t"),
    assignee_id: null,
    task: "",
    deliverables: [],
    checks: [{ id: newKey("c"), kind: "manual", text: "" }],
    max_fix_rounds: 2,
  };
}

/** Read-only progress of a running or finished Goal: each task, its checks and failures. */
export function GoalProgress({
  goal,
  bots,
}: {
  goal: GroupGoal;
  bots: WorkspaceBot[];
}) {
  const { t } = useTranslation();
  const name = (id: string | null | undefined) =>
    bots.find((bot) => bot.agent_id === id)?.name ?? id ?? t("octopBot.admin");
  return (
    <div className={styles.goalProgress}>
      {goal.summary && <Alert type="success" message={goal.summary} />}
      {goal.stages.map((stage, index) => (
        <section key={stage.id} className={styles.stage}>
          <header>
            <strong>{t("octopBot.stage", { number: index + 1 })}</strong>{" "}
            {stage.title} <Tag>{t("botGoal.stage_" + stage.status)}</Tag>
          </header>
          {stage.evidence && <small>{stage.evidence}</small>}
          {stage.tasks.map((task) => (
            <div key={task.id} className={styles.goalTask}>
              <div>
                <strong>{name(task.assignee_id)}</strong> · {task.task}{" "}
                <Tag>{t("botGoal.task_" + (task.status ?? "pending"))}</Tag>
                {Boolean(task.fix_rounds) && (
                  <small>
                    {t("botGoal.fixRounds", {
                      used: task.fix_rounds,
                      max: task.max_fix_rounds,
                    })}
                  </small>
                )}
              </div>
              <ul>
                {task.checks.map((check) => {
                  const result = task.results?.find(
                    (item) => item.check_id === check.id,
                  );
                  const mark =
                    result?.passed === true
                      ? "✓"
                      : result?.passed === false
                      ? "✗"
                      : "·";
                  return (
                    <li
                      key={check.id}
                      data-passed={result?.passed ?? undefined}
                    >
                      {mark} {t("botGoal.check_" + check.kind)}
                      {check.deliverable &&
                        " · " +
                          (task.deliverables.find(
                            (item) => item.id === check.deliverable,
                          )?.path ?? check.deliverable)}
                      {check.text && " · " + check.text}
                      {check.reviewer_id && " · " + name(check.reviewer_id)}
                      {result?.detail && <small> — {result.detail}</small>}
                    </li>
                  );
                })}
              </ul>
              {task.failures?.map((failure) => (
                <Alert key={failure} type="warning" message={failure} />
              ))}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

export function GoalForm({
  group,
  bots,
  goal,
  onClose,
  onSaved,
}: {
  group: BotGroup;
  bots: WorkspaceBot[];
  goal: GroupGoal | null;
  onClose: () => void;
  onSaved: (value: GroupGoal) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<GroupGoal>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const editable = !goal || EDITABLE.has(goal.status);
  const options = bots
    .filter((bot) => group.member_ids.includes(bot.agent_id))
    .map((bot) => ({ label: bot.name, value: bot.agent_id }));
  const save = async (values: GroupGoal) => {
    // Enter in a field can resubmit while the first save is still in flight.
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const prior = new Map(
        (goal?.stages ?? []).flatMap((stage) =>
          stage.tasks.map((task) => [task.id, task] as const),
        ),
      );
      onSaved(
        await octopBotApi.saveGoal(group.group_id, {
          ...(goal ?? {}),
          ...values,
          version: 2,
          status: goal?.status ?? "draft",
          constraints: (values.constraints ?? []).filter((c) => c.trim()),
          stages: (values.stages ?? []).map((stage) => ({
            ...stage,
            status: stage.status ?? "pending",
            evidence: stage.evidence ?? "",
            tasks: (stage.tasks ?? []).map((task) => ({
              // Progress fields the form does not show stay as they were.
              ...prior.get(task.id),
              ...task,
              assignee_id: task.assignee_id ?? null,
              deliverables: task.deliverables ?? [],
              checks: task.checks ?? [],
            })),
          })),
        }),
      );
    } catch (e) {
      setError(apiErrorMessage(e, t("octopBot.failed"), t));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      width={editable ? 720 : 600}
      title={t("octopBot.goal")}
      onCancel={saving ? undefined : onClose}
      closable={!saving}
      maskClosable={!saving}
      cancelButtonProps={{ disabled: saving }}
      onOk={() => (editable ? form.submit() : onClose())}
      okText={t(editable ? "octopBot.save" : "common.close")}
      confirmLoading={saving}
    >
      {goal && goal.status !== "draft" && (
        <GoalProgress goal={goal} bots={bots} />
      )}
      {goal?.revision && (
        <>
          <Alert
            type="info"
            message={t("botGoal.revisionTitle")}
            description={goal.revision.reason}
          />
          <GoalProgress
            goal={{ ...goal, stages: goal.revision.stages, summary: "" }}
            bots={bots}
          />
        </>
      )}
      {editable && (
        <Form
          layout="vertical"
          form={form}
          disabled={saving}
          onFinish={(values) => void save(values)}
          initialValues={
            goal ?? { title: "", criteria: "", constraints: [], stages: [] }
          }
        >
          <Form.Item
            name="title"
            label={t("octopBot.goalTitle")}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input autoFocus />
          </Form.Item>
          <Form.Item
            name="criteria"
            label={t("octopBot.criteria")}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} />
          </Form.Item>
          <Form.Item name="constraints" label={t("botGoal.constraints")}>
            <Select mode="tags" open={false} tokenSeparators={["\n"]} />
          </Form.Item>
          <Form.List name="stages">
            {(stages, stageOps) => (
              <>
                {stages.map((stage) => (
                  <div className={styles.stage} key={stage.key}>
                    <Space align="start" wrap>
                      <Form.Item
                        name={[stage.name, "title"]}
                        label={t("octopBot.stage", { number: stage.name + 1 })}
                        rules={[{ required: true, whitespace: true }]}
                      >
                        <Input />
                      </Form.Item>
                      <Button
                        type="text"
                        icon={<Trash2 size={16} />}
                        aria-label={t("octopBot.deleteStage")}
                        onClick={() => stageOps.remove(stage.name)}
                      />
                    </Space>
                    <GoalTasks
                      stage={stage.name}
                      options={options}
                      form={form}
                    />
                  </div>
                ))}
                <Button
                  icon={<Plus size={15} />}
                  onClick={() =>
                    stageOps.add({
                      id: newKey("s"),
                      title: "",
                      status: "pending",
                      evidence: "",
                      tasks: [newTask()],
                    })
                  }
                >
                  {t("octopBot.addStage")}
                </Button>
              </>
            )}
          </Form.List>
          {error && <Alert type="error" showIcon message={error} />}
        </Form>
      )}
    </Modal>
  );
}

function GoalTasks({
  stage,
  options,
  form,
}: {
  stage: number;
  options: { label: string; value: string }[];
  form: ReturnType<typeof Form.useForm<GroupGoal>>[0];
}) {
  const { t } = useTranslation();
  return (
    <Form.List name={[stage, "tasks"]}>
      {(tasks, taskOps) => (
        <>
          {tasks.map((task) => {
            const files: GoalDeliverable[] =
              form.getFieldValue([
                "stages",
                stage,
                "tasks",
                task.name,
                "deliverables",
              ]) ?? [];
            return (
              <div className={styles.goalTask} key={task.key}>
                <Space align="start" wrap>
                  <Form.Item
                    name={[task.name, "assignee_id"]}
                    label={t("octopBot.assignee")}
                  >
                    <Select
                      allowClear
                      options={options}
                      style={{ minWidth: 140 }}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[task.name, "max_fix_rounds"]}
                    label={t("botGoal.maxFixRounds")}
                  >
                    <InputNumber min={0} max={2} precision={0} />
                  </Form.Item>
                  <Button
                    type="text"
                    icon={<Trash2 size={16} />}
                    aria-label={t("botGoal.deleteTask")}
                    onClick={() => taskOps.remove(task.name)}
                  />
                </Space>
                <Form.Item
                  name={[task.name, "task"]}
                  label={t("botGoal.task")}
                  rules={[{ required: true, whitespace: true }]}
                >
                  <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
                </Form.Item>
                <Form.List name={[task.name, "deliverables"]}>
                  {(items, ops) => (
                    <>
                      {items.map((item) => (
                        <Space key={item.key} align="start" wrap>
                          <Form.Item
                            name={[item.name, "path"]}
                            label={t("botGoal.file")}
                            rules={[{ required: true, whitespace: true }]}
                          >
                            <Input placeholder="report.md" />
                          </Form.Item>
                          <Form.Item
                            name={[item.name, "kind"]}
                            label={t("botGoal.fileKind")}
                          >
                            <Select
                              style={{ minWidth: 90 }}
                              options={FILE_KINDS.map((value) => ({
                                value,
                                label: value,
                              }))}
                            />
                          </Form.Item>
                          <Form.Item
                            name={[item.name, "sections"]}
                            label={t("botGoal.sections")}
                          >
                            <Select
                              mode="tags"
                              open={false}
                              style={{ minWidth: 160 }}
                            />
                          </Form.Item>
                          <Button
                            type="text"
                            icon={<Trash2 size={16} />}
                            aria-label={t("botGoal.deleteFile")}
                            onClick={() => ops.remove(item.name)}
                          />
                        </Space>
                      ))}
                      <Button
                        size="small"
                        icon={<Plus size={14} />}
                        onClick={() =>
                          ops.add({ id: newKey("f"), path: "", kind: "md" })
                        }
                      >
                        {t("botGoal.addFile")}
                      </Button>
                    </>
                  )}
                </Form.List>
                <Form.List name={[task.name, "checks"]}>
                  {(items, ops) => (
                    <>
                      {items.map((item) => (
                        <Space key={item.key} align="start" wrap>
                          <Form.Item
                            name={[item.name, "kind"]}
                            label={t("botGoal.checkKind")}
                          >
                            <Select
                              style={{ minWidth: 130 }}
                              options={CHECK_KINDS.map((value) => ({
                                value,
                                label: t("botGoal.check_" + value),
                              }))}
                            />
                          </Form.Item>
                          <Form.Item
                            name={[item.name, "deliverable"]}
                            label={t("botGoal.file")}
                          >
                            <Select
                              allowClear
                              style={{ minWidth: 130 }}
                              options={files.map((file) => ({
                                value: file.id,
                                label: file.path || file.id,
                              }))}
                            />
                          </Form.Item>
                          <Form.Item
                            name={[item.name, "columns"]}
                            label={t("botGoal.columns")}
                          >
                            <Select
                              mode="tags"
                              open={false}
                              style={{ minWidth: 140 }}
                            />
                          </Form.Item>
                          <Form.Item
                            name={[item.name, "text"]}
                            label={t("botGoal.checkText")}
                          >
                            <Input />
                          </Form.Item>
                          <Form.Item
                            name={[item.name, "reviewer_id"]}
                            label={t("botGoal.reviewer")}
                          >
                            <Select
                              allowClear
                              options={options}
                              style={{ minWidth: 120 }}
                            />
                          </Form.Item>
                          <Button
                            type="text"
                            icon={<Trash2 size={16} />}
                            aria-label={t("botGoal.deleteCheck")}
                            onClick={() => ops.remove(item.name)}
                          />
                        </Space>
                      ))}
                      <Button
                        size="small"
                        icon={<Plus size={14} />}
                        onClick={() =>
                          ops.add({ id: newKey("c"), kind: "exists" })
                        }
                      >
                        {t("botGoal.addCheck")}
                      </Button>
                    </>
                  )}
                </Form.List>
              </div>
            );
          })}
          <Button
            size="small"
            icon={<Plus size={14} />}
            onClick={() => taskOps.add(newTask())}
          >
            {t("botGoal.addTask")}
          </Button>
        </>
      )}
    </Form.List>
  );
}
