import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, Space } from "antd";
import {
  aiTeamApi,
  type AiTeamRoleEngineSpec,
} from "../../../api/modules/octopBot";
import type { NewTaskModalPrefill, NewTaskModalProps } from "./newTaskProps";
export type { NewTaskModalPrefill, NewTaskModalProps } from "./newTaskProps";
import type { CodeSourceSelection } from "../aiTeam/CodeSourcePicker";
import { extractTaskTitle } from "../aiTeamUtils";
import {
  clearNewTaskDraft,
  formatCombinedAttachmentText,
  hasNewTaskDraftContent,
  MAX_TASK_ATTACH_COUNT,
  MAX_TASK_INPUT_CHARS,
  movePipelineRoleId,
  parseUploadedTaskFile,
  readNewTaskDraft,
  resolveDefaultNewTaskRoleIds,
  resolveTaskInputDocName,
  togglePipelineRoleId,
  writeNewTaskDraft,
  type NewTaskDraft,
  type TaskUploadedDoc,
} from "./modalHelpers";
import { NewTaskComposerSection } from "./NewTaskComposerSection";
import { NewTaskMetaFields } from "./NewTaskMetaFields";
import { useExecutionEngineCatalog } from "./RoleEngineFields";
import { buildTaskAssignment } from "./roleEngineHelpers";
import { NewTaskAdvancedRolesSection } from "./TaskRolesAssignmentSection";
import { SopPickerField } from "../aiTeam/sopCanvas/SopPickerField";
import {
  ControlledExecutionFields,
  controlledFailure,
  minimumProjectActions,
  projectRunnerFor,
  createDefaultControlledOptions,
  submitControlledGoalFromModal,
  type ControlledDraftOptions,
} from "./ControlledExecutionFields";

const EMPTY_NEW_TASK_DRAFT: NewTaskDraft = {
  promptText: "",
  customTitle: "",
  attachFiles: [],
  codeSelection: null,
};

function hasNewTaskPrefill(prefill?: NewTaskModalPrefill | null): boolean {
  return Boolean(prefill?.goal || prefill?.input_content || prefill?.name);
}

export function NewTaskModal({
  open,
  onClose,
  currentUserId,
  users = [],
  availableRoles,
  codeSources,
  sopTemplates,
  onCodeSourcesChanged,
  activeTeamId,
  projects = [],
  prefill,
  defaultControlled = false,
  chatPublication,
  onControlledCreated,
  onCreated,
  toast,
}: NewTaskModalProps) {
  const { t } = useTranslation();
  const [promptText, setPromptText] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [projectId, setProjectId] = useState("");
  const [attachFiles, setAttachFiles] = useState<TaskUploadedDoc[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [approverId, setApproverId] = useState<number>(currentUserId || 0);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([
    "ai-planner",
    "ai-executor",
    "ai-checker",
  ]);
  const [taskRoleEngines, setTaskRoleEngines] = useState<
    Record<string, AiTeamRoleEngineSpec>
  >({});
  const engineCatalog = useExecutionEngineCatalog(open);
  const [codeSelection, setCodeSelection] =
    useState<CodeSourceSelection | null>(null);
  const [selectedSopId, setSelectedSopId] = useState<string | null>(null);
  const [codeHintDismissed, setCodeHintDismissed] = useState(false);
  const [codePickerOpenSignal, setCodePickerOpenSignal] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [controlledMode, setControlledMode] = useState(defaultControlled);
  const [controlledOpts, setControlledOpts] = useState<ControlledDraftOptions>(
    () => createDefaultControlledOptions(Boolean(activeTeamId)),
  );
  const controlledCmdRef = useRef<{ body: string; id: string }>();
  const visibilityCustomizedRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const draftEpochRef = useRef(0);
  const wasOpenRef = useRef(false);
  const prevPrefillRef = useRef<NewTaskModalPrefill | null | undefined>(
    undefined,
  );
  const rolesCustomizedRef = useRef(false);
  const dirtyDraftRef = useRef(false);
  const draftStateRef = useRef<NewTaskDraft>(EMPTY_NEW_TASK_DRAFT);
  const openedScopeRef = useRef<{ userId?: number; teamId?: string | null }>({
    userId: currentUserId,
    teamId: activeTeamId,
  });
  const latestMetaRef = useRef({
    currentUserId,
    activeTeamId,
    users,
    availableRoles,
  });
  latestMetaRef.current = {
    currentUserId,
    activeTeamId,
    users,
    availableRoles,
  };
  const uploadingFiles = uploadingCount > 0;

  const commitDraft = (next: NewTaskDraft) => {
    draftStateRef.current = next;
    dirtyDraftRef.current = true;
    writeNewTaskDraft(
      latestMetaRef.current.currentUserId,
      latestMetaRef.current.activeTeamId,
      next,
    );
  };

  const updatePromptText = (next: string) => {
    setPromptText(next);
    commitDraft({ ...draftStateRef.current, promptText: next });
  };

  const updateCustomTitle = (next: string) => {
    setCustomTitle(next);
    commitDraft({ ...draftStateRef.current, customTitle: next });
  };

  const updateCodeSelection = (next: CodeSourceSelection | null) => {
    setCodeSelection(next);
    commitDraft({ ...draftStateRef.current, codeSelection: next });
  };

  const removeAttachFile = (id: string) => {
    const nextFiles = draftStateRef.current.attachFiles.filter(
      (item) => item.id !== id,
    );
    setAttachFiles(nextFiles);
    commitDraft({ ...draftStateRef.current, attachFiles: nextFiles });
  };

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    const prefillChangedWhileOpen =
      open &&
      wasOpenRef.current &&
      prefill !== prevPrefillRef.current &&
      hasNewTaskPrefill(prefill);
    wasOpenRef.current = open;
    prevPrefillRef.current = prefill;

    if (!open) {
      draftEpochRef.current += 1;
      setUploadingCount(0);
      return;
    }

    if (!justOpened && !prefillChangedWhileOpen) {
      return;
    }

    const {
      currentUserId: latestUserId,
      activeTeamId: latestTeamId,
      users: latestUsers,
      availableRoles: latestRoles,
    } = latestMetaRef.current;

    draftEpochRef.current += 1;
    rolesCustomizedRef.current = false;
    openedScopeRef.current = { userId: latestUserId, teamId: latestTeamId };
    setUploadingCount(0);
    setCodeHintDismissed(false);
    setCodePickerOpenSignal(0);

    const usePrefill = hasNewTaskPrefill(prefill);
    const nextDraft: NewTaskDraft = usePrefill
      ? {
          promptText: prefill?.goal || prefill?.input_content || "",
          customTitle: prefill?.name || "",
          attachFiles: [],
          codeSelection: null,
        }
      : readNewTaskDraft(latestUserId, latestTeamId) ?? EMPTY_NEW_TASK_DRAFT;

    const project = prefill?.project_id ?? nextDraft.projectId ?? "";
    setProjectId(project);
    draftStateRef.current = { ...nextDraft, projectId: project };
    dirtyDraftRef.current = !usePrefill && hasNewTaskDraftContent(nextDraft);
    setPromptText(nextDraft.promptText);
    setCustomTitle(nextDraft.customTitle);
    setAttachFiles(nextDraft.attachFiles);
    setCodeSelection(nextDraft.codeSelection);
    setSelectedSopId(prefill?.sop_template_id ?? null);
    setAdvancedOpen(Boolean(nextDraft.customTitle));
    setApproverId(latestUserId || latestUsers[0]?.id || 0);
    setSelectedRoleIds(resolveDefaultNewTaskRoleIds(latestRoles));
    setTaskRoleEngines({});
    setControlledMode(Boolean(defaultControlled));
    setControlledOpts(createDefaultControlledOptions(Boolean(latestTeamId)));
    visibilityCustomizedRef.current = false;
    controlledCmdRef.current = undefined;
  }, [open, prefill, defaultControlled]);

  useEffect(() => {
    if (!open || visibilityCustomizedRef.current) return;
    setControlledOpts((prev) => {
      const nextVis = activeTeamId ? "workspace" : "private";
      return prev.visibility === nextVis
        ? prev
        : { ...prev, visibility: nextVis };
    });
  }, [open, activeTeamId]);

  useEffect(() => {
    if (!open || !dirtyDraftRef.current) return;
    writeNewTaskDraft(currentUserId, activeTeamId, draftStateRef.current);
  }, [open, currentUserId, activeTeamId]);

  useEffect(() => {
    if (!open) return;
    setApproverId((prev) =>
      prev && (users.length === 0 || users.some((u) => u.id === prev))
        ? prev
        : currentUserId || users[0]?.id || 0,
    );
  }, [open, currentUserId, users]);

  useEffect(() => {
    if (!open || rolesCustomizedRef.current || availableRoles.length === 0)
      return;
    setSelectedRoleIds(resolveDefaultNewTaskRoleIds(availableRoles));
  }, [open, availableRoles]);

  const toggleRole = (aid: string) => {
    rolesCustomizedRef.current = true;
    setSelectedRoleIds((prev) => togglePipelineRoleId(prev, aid, 0));
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    rolesCustomizedRef.current = true;
    setSelectedRoleIds((prev) => movePipelineRoleId(prev, idx, delta));
  };

  const changeTaskRoleEngine = (aid: string, spec: AiTeamRoleEngineSpec) => {
    rolesCustomizedRef.current = true;
    setTaskRoleEngines((prev) => ({ ...prev, [aid]: spec }));
  };

  const combinedAttachmentText = useMemo(
    () =>
      formatCombinedAttachmentText(
        attachFiles,
        t("aiTeamModal.attachmentHeading", "附件"),
      ),
    [attachFiles, t],
  );

  const overCharLimit = combinedAttachmentText.length > MAX_TASK_INPUT_CHARS;

  const ingestFiles = async (incoming: File[]) => {
    if (!incoming.length || uploadingFiles) return;
    const epoch = draftEpochRef.current;
    const slotsLeft = MAX_TASK_ATTACH_COUNT - attachFiles.length;
    if (slotsLeft <= 0) {
      toast(
        t("aiTeamModal.maxFilesWarn", {
          max: MAX_TASK_ATTACH_COUNT,
          defaultValue: `最多可上传 ${MAX_TASK_ATTACH_COUNT} 份文件`,
        }),
        "warn",
      );
      return;
    }
    const batch = incoming.slice(0, slotsLeft);
    if (incoming.length > slotsLeft) {
      toast(
        t("aiTeamModal.maxFilesClippedWarn", {
          max: MAX_TASK_ATTACH_COUNT,
          kept: slotsLeft,
          defaultValue: `最多可上传 ${MAX_TASK_ATTACH_COUNT} 份文件，已截取前 ${slotsLeft} 份`,
        }),
        "warn",
      );
    }
    setUploadingCount((c) => c + 1);
    try {
      const parsedDocs: TaskUploadedDoc[] = [];
      for (const file of batch) {
        if (draftEpochRef.current !== epoch) return;
        try {
          const doc = await parseUploadedTaskFile(file, t);
          if (draftEpochRef.current !== epoch) return;
          parsedDocs.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            ...doc,
          });
        } catch (err) {
          if (draftEpochRef.current !== epoch) return;
          toast(
            err instanceof Error
              ? err.message
              : t("aiTeamModal.uploadFailed", {
                  name: file.name,
                  defaultValue: `上传「${file.name}」失败`,
                }),
            "error",
          );
        }
      }
      if (draftEpochRef.current === epoch && parsedDocs.length > 0) {
        const nextFiles = [...draftStateRef.current.attachFiles, ...parsedDocs];
        setAttachFiles(nextFiles);
        commitDraft({ ...draftStateRef.current, attachFiles: nextFiles });
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    }
  };

  const runner = projectRunnerFor(
    engineCatalog,
    controlledOpts,
    availableRoles,
  );
  const underBudget =
    controlledMode &&
    controlledOpts.action_budget < minimumProjectActions(controlledOpts);
  const needsConsent =
    controlledMode && !!runner && controlledOpts.project_runner !== runner;
  const handleSubmit = async () => {
    if (underBudget || needsConsent || submitting) return;
    const raw = promptText.trim();
    if (!raw && attachFiles.length === 0) {
      toast(
        t(
          "aiTeamModal.emptyTaskWarn",
          "先写几句要让 AI 团队做什么，或上传任务资料文件",
        ),
        "warn",
      );
      return;
    }
    if (overCharLimit) {
      toast(
        t("aiTeamModal.totalCharsExceededWarn", {
          current: combinedAttachmentText.length,
          max: MAX_TASK_INPUT_CHARS,
          defaultValue: `已上传资料合计 ${combinedAttachmentText.length} 字，超过 ${MAX_TASK_INPUT_CHARS} 字上限，请移除或精简部分文件后再提交`,
        }),
        "warn",
      );
      return;
    }
    const inputDocName = resolveTaskInputDocName(attachFiles, (first, count) =>
      t("aiTeamModal.multiDocName", {
        first,
        count,
        defaultValue: `${first} 等 ${count} 份文件`,
      }),
    );
    const title =
      customTitle.trim() || extractTaskTitle(raw, attachFiles[0]?.name);
    const resetLocalDraft = () => {
      clearNewTaskDraft(currentUserId, activeTeamId);
      clearNewTaskDraft(
        openedScopeRef.current.userId,
        openedScopeRef.current.teamId,
      );
      draftStateRef.current = EMPTY_NEW_TASK_DRAFT;
      dirtyDraftRef.current = false;
      setPromptText("");
      setCustomTitle("");
      setAttachFiles([]);
      setCodeSelection(null);
    };
    setSubmitting(true);
    try {
      const origin = await chatPublication?.source();
      if (controlledMode) {
        const res = await submitControlledGoalFromModal({
          chatSource: origin,
          goalText: raw,
          projectId,
          materials: combinedAttachmentText,
          teamId: activeTeamId || null,
          deciderId: approverId || currentUserId || users[0]?.id || 0,
          ownerId: currentUserId || users[0]?.id || 0,
          options: { ...controlledOpts, project_runner: runner },
          commandRef: controlledCmdRef,
          requiredMsg: t("controlledGoal.required"),
          failedMsg: t("controlledGoal.failed"),
        });
        resetLocalDraft();
        if (origin) await chatPublication?.created(origin, res.target_id);
        else
          await (onControlledCreated
            ? onControlledCreated({ target_id: res.target_id, goal: raw })
            : toast(`已发布受控任务「${title}」`, "success"));
        onClose();
        return;
      }
      const res = await aiTeamApi.createTask({
        chat_source: origin,
        name: title,
        goal: raw,
        input_doc_name: inputDocName,
        input_content: combinedAttachmentText,
        approver_user_id: approverId || undefined,
        team_id: activeTeamId || undefined,
        project_id: projectId.trim() || undefined,
        ...buildTaskAssignment(selectedSopId, selectedRoleIds, taskRoleEngines),
        code_source_id: codeSelection?.source_id || undefined,
        code_branch: codeSelection?.branch || undefined,
        code_subdirectory: codeSelection?.subdirectory || undefined,
      });
      resetLocalDraft();
      if (origin) await chatPublication?.created(origin, res.group?.group_id);
      else {
        toast(
          selectedSopId
            ? `已按 SOP 发布「${title}」`
            : `已交给 AI 团队处理「${title}」`,
          "success",
        );
        onCreated?.(res);
      }
      onClose();
    } catch (err) {
      toast(
        controlledMode
          ? controlledFailure(err, t)
          : err instanceof Error
          ? err.message
          : "创建任务失败",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const roleMap = new Map(availableRoles.map((r) => [r.agent_id, r]));

  return (
    <Modal
      open={open}
      centered
      maskClosable={false}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      okButtonProps={{
        disabled:
          uploadingFiles || overCharLimit || needsConsent || underBudget,
      }}
      confirmLoading={submitting}
      title={t("controlledGoal.publishTask", "发布任务")}
      okText={t("controlledGoal.publishTask", "发布任务")}
      width={620}
      styles={{
        body: {
          maxHeight: "calc(100vh - 220px)",
          overflowY: "auto",
          paddingRight: 4,
        },
      }}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div style={{ fontSize: 12.5, color: "var(--fn-text-secondary)" }}>
          {selectedSopId && !controlledMode
            ? "发布后按画布顺序推进。人工节点等待提交，专家节点就绪后自动执行。"
            : "提出需求后，AI 会自动邀请相关同事一起修改和确认（也可指定他人最终确认），大家确认前不会自己直接通过。"}
        </div>

        <NewTaskComposerSection
          open={open}
          activeTeamId={activeTeamId}
          promptText={promptText}
          onPromptTextChange={updatePromptText}
          attachFiles={attachFiles}
          onRemoveAttachFile={removeAttachFile}
          onIngestFiles={(files) => void ingestFiles(files)}
          combinedCharCount={combinedAttachmentText.length}
          overCharLimit={overCharLimit}
          uploadingFiles={uploadingFiles}
          submitting={submitting}
          codeSelection={codeSelection}
          onCodeSelectionChange={updateCodeSelection}
          codeSources={codeSources}
          onCodeSourcesChanged={onCodeSourcesChanged}
          codeHintDismissed={codeHintDismissed}
          onDismissCodeHint={() => setCodeHintDismissed(true)}
          codePickerOpenSignal={codePickerOpenSignal}
          onRequestOpenCodePicker={() => setCodePickerOpenSignal((n) => n + 1)}
          hideCodePicker={controlledMode}
          toast={toast}
        />

        {!controlledMode && (
          <SopPickerField
            templates={sopTemplates}
            value={selectedSopId}
            onChange={setSelectedSopId}
          />
        )}

        <NewTaskMetaFields
          projectId={projectId}
          projects={projects}
          onProjectChange={(value) => {
            setProjectId(value);
            commitDraft({ ...draftStateRef.current, projectId: value });
          }}
          users={users}
          currentUserId={currentUserId}
          approverId={approverId}
          onApproverChange={setApproverId}
          onPickExample={updatePromptText}
        />

        <ControlledExecutionFields
          projectRunner={runner}
          enabled={controlledMode}
          onToggle={(next) => {
            setControlledMode(next);
            if (next && codeSelection?.source_id) {
              setControlledOpts((prev) =>
                prev.source_ids.includes(codeSelection.source_id)
                  ? prev
                  : {
                      ...prev,
                      source_ids: [...prev.source_ids, codeSelection.source_id],
                      source_permissions: {
                        ...prev.source_permissions,
                        [codeSelection.source_id]:
                          prev.source_permissions[codeSelection.source_id] ??
                          "read",
                      },
                    },
              );
            }
          }}
          options={controlledOpts}
          onChange={(patch) => {
            if (patch.visibility !== undefined) {
              visibilityCustomizedRef.current = true;
            }
            setControlledOpts((prev) => ({ ...prev, ...patch }));
          }}
          hasTeam={Boolean(activeTeamId)}
          availableRoles={availableRoles}
          codeSources={codeSources}
        />

        {!controlledMode && (
          <NewTaskAdvancedRolesSection
            sop={!!selectedSopId}
            advancedOpen={advancedOpen}
            onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
            customTitle={customTitle}
            onCustomTitleChange={updateCustomTitle}
            availableRoles={availableRoles}
            selectedRoleIds={selectedRoleIds}
            roleMap={roleMap}
            taskRoleEngines={taskRoleEngines}
            catalog={engineCatalog}
            onToggleRole={toggleRole}
            onMoveRole={moveRole}
            onChangeRoleEngine={changeTaskRoleEngine}
          />
        )}
      </Space>
    </Modal>
  );
}
