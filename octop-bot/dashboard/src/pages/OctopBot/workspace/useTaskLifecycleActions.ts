import { useState } from "react";
import {
  aiTeamApi,
  type AiTeamDeliverableVersion,
  type AiTeamOverview,
  type AiTeamPipelineRole,
  type AiTeamRoleEngineSpec,
  type AiTeamTaskDetail,
  type AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import type { CodeSourceSelection } from "../aiTeam/CodeSourcePicker";
import type { QaStreamingState } from "../aiTeam/TaskDetailMiddle";
import type { TourStepId } from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";
import {
  pickQaResponderRole,
  shouldUseQaComposerMode,
  type ComposerActionMode,
  type PendingAttachment,
} from "./workspaceSelectors";

interface UseTaskLifecycleActionsParams {
  activeGroup: AiTeamTaskSummary | null;
  activeRoles: AiTeamPipelineRole[];
  versions: AiTeamDeliverableVersion[];
  curVer: AiTeamDeliverableVersion | null;
  urlGroupId?: string;
  showArchived: boolean;
  composerText: string;
  activeComposerMode: ComposerActionMode;
  pendingAttach: PendingAttachment | null;
  qaStreaming: QaStreamingState | null;
  toast: ToastFn;
  loadBundle: (
    gid?: string | null,
    tid?: string | null,
    includeArchivedOverride?: boolean,
    strictUrlTarget?: boolean,
  ) => Promise<AiTeamOverview | null>;
  applyOverviewSnapshot: (next: AiTeamOverview) => void;
  applyPausedTaskDetail: (gid: string, detail: AiTeamTaskDetail) => void;
  applyCodeSourceTaskDetail: (detail: AiTeamTaskDetail) => void;
  returnToBoard: (notifyNav?: boolean) => void;
  onUpdateComposerText: (next: string) => void;
  onClearPendingAttach: () => void;
  onStartOptimisticQaStream: (state: QaStreamingState) => void;
  onClearQaStreaming: () => void;
  onClearStreamingDraft: () => void;
  onCloseApproveModal: () => void;
  markTourStepDone: (stepId: TourStepId, advanceToStepId?: TourStepId) => void;
}

export function useTaskLifecycleActions(params: UseTaskLifecycleActionsParams) {
  const {
    activeGroup,
    activeRoles,
    versions,
    curVer,
    urlGroupId,
    showArchived,
    composerText,
    activeComposerMode,
    pendingAttach,
    qaStreaming,
    toast,
    loadBundle,
    applyOverviewSnapshot,
    applyPausedTaskDetail,
    applyCodeSourceTaskDetail,
    returnToBoard,
    onUpdateComposerText,
    onClearPendingAttach,
    onStartOptimisticQaStream,
    onClearQaStreaming,
    onClearStreamingDraft,
    onCloseApproveModal,
    markTourStepDone,
  } = params;

  const [sendingMsg, setSendingMsg] = useState(false);
  const [approvingTask, setApprovingTask] = useState(false);
  const [pausingTask, setPausingTask] = useState(false);
  const [resumingTask, setResumingTask] = useState(false);

  const handleSendTaskMessage = async (overrideText?: string) => {
    if (
      !activeGroup ||
      sendingMsg ||
      pausingTask ||
      resumingTask ||
      qaStreaming
    ) {
      return;
    }
    const text = (overrideText ?? composerText).trim();
    if (!text && !pendingAttach) return;
    const useQaMode = shouldUseQaComposerMode({
      activeGroup,
      curVer,
      composerMode: activeComposerMode,
    });

    setSendingMsg(true);
    try {
      if (useQaMode) {
        const responder = pickQaResponderRole(activeRoles);
        onStartOptimisticQaStream({
          agentId: responder?.agent_id || "ai-executor",
          roleName: responder?.name || "工作 AI",
          text: "",
        });
        await aiTeamApi.askTaskQuestion(activeGroup.group_id, {
          text,
          version: curVer?.version ?? null,
          attachment_name: pendingAttach?.name ?? null,
          attachment_content: pendingAttach?.content ?? null,
        });
        if (!overrideText) onUpdateComposerText("");
        onClearPendingAttach();
        await loadBundle(activeGroup.group_id);
      } else {
        const res = await aiTeamApi.postTaskMessage(activeGroup.group_id, {
          text,
          attachment_name: pendingAttach?.name ?? null,
          attachment_content: pendingAttach?.content ?? null,
        });
        if (!overrideText) onUpdateComposerText("");
        onClearPendingAttach();
        await loadBundle(activeGroup.group_id);
        if (res.conflict) {
          toast("大家意见不一致，请先在卡片中选定统一方案", "warn");
        } else if (res.llm_error) {
          toast(res.llm_error, "error");
        } else if (curVer) {
          markTourStepDone("revise_diff");
          toast("已提交修改意见，AI 正在按意见生成新版…", "info");
        }
      }
    } catch (err) {
      if (useQaMode) onClearQaStreaming();
      toast(err instanceof Error ? err.message : "发送失败", "error");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSubmitRevision = async (comment: string) => {
    const latestVersion = versions[0]?.version ?? curVer?.version;
    if (!activeGroup || !latestVersion) return false;
    try {
      const res = await aiTeamApi.rejectDeliverable(
        activeGroup.group_id,
        latestVersion,
        comment,
      );
      await loadBundle(activeGroup.group_id);
      if (res.llm_error) {
        toast(res.llm_error, "error");
        return false;
      }
      if (res.conflict) {
        toast("发现意见不一致，请先在左侧卡片选定统一方案", "warn");
      } else {
        markTourStepDone("revise_diff");
        toast("已提交修改意见，AI 正在按意见生成新版…", "info");
      }
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "提交修改意见失败", "error");
      return false;
    }
  };

  const handleAdoptQaAsRevision = (answerText: string) => {
    const clean = answerText.trim();
    if (!clean) return;
    const comment = `请结合以下问答结论修改并完善报告：\n${clean.slice(
      0,
      1200,
    )}`;
    void handleSubmitRevision(comment);
  };

  const handleCancelExecCountdown = async (gidOverride?: string) => {
    const gid = gidOverride || activeGroup?.group_id;
    if (!gid) return;
    try {
      await aiTeamApi.cancelExecution(gid);
      await loadBundle(gid);
      toast("已成功拦截！AI 未执行任何操作", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "撤销失败", "error");
    }
  };

  const handleConfirmApprovedWithPlan = async (confirmedHighRisk: boolean) => {
    if (!activeGroup || !curVer || approvingTask) return;
    setApprovingTask(true);
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.approveDeliverable(
        gid,
        curVer.version,
        confirmedHighRisk,
      );
      onCloseApproveModal();
      markTourStepDone("confirm_approve");
      await loadBundle(gid);
      toast("已批准！8 秒后由 AI 开始执行，点错可立即撤销", "warn", {
        label: "立即撤销",
        onClick: () => {
          void handleCancelExecCountdown(gid);
        },
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : "确认失败", "error");
    } finally {
      setApprovingTask(false);
    }
  };

  const handleStartExecNow = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.startExecutionNow(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "启动执行失败", "error");
    }
  };

  const handleEmergencyStopExec = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.stopExecution(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
      toast("已紧急停止 AI 执行，后续未执行步骤已全部拦截", "warn");
    } catch (err) {
      toast(err instanceof Error ? err.message : "停止失败", "error");
    }
  };

  const handleRollbackExec = async () => {
    if (!activeGroup) return;
    try {
      const res = await aiTeamApi.rollbackExecution(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
      toast(
        res.irreversible_count > 0
          ? `已撤回 ${res.reverted_count} 项可恢复操作，另有 ${res.irreversible_count} 项不可自动撤回，请核对影响`
          : `已撤回全部 ${res.reverted_count} 项操作，任务已退回修改`,
        res.irreversible_count > 0 ? "warn" : "success",
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "撤回失败", "error");
    }
  };

  const handleBindTaskCodeSource = async (next: CodeSourceSelection | null) => {
    if (!activeGroup) return;
    try {
      const detail = await aiTeamApi.bindTaskCodeSource(activeGroup.group_id, {
        code_source_id: next ? next.source_id : "",
        code_branch: next?.branch || "",
        code_subdirectory: next?.subdirectory || "",
      });
      applyCodeSourceTaskDetail(detail);
      toast(
        next
          ? `已关联代码项目「${detail.group.code_source?.name || ""}」`
          : "已取消代码项目关联",
        "success",
      );
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "更新代码项目关联失败",
        "error",
      );
      throw err;
    }
  };

  const handlePauseTask = async () => {
    if (!activeGroup || pausingTask) return;
    setPausingTask(true);
    const gid = activeGroup.group_id;
    try {
      const detail = await aiTeamApi.pauseTask(gid);
      onClearStreamingDraft();
      if (detail?.group) {
        applyPausedTaskDetail(gid, detail);
      }
      await loadBundle(gid);
      toast("任务已暂停", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "暂停失败", "error");
    } finally {
      setPausingTask(false);
    }
  };

  const handleResumeTask = async () => {
    if (!activeGroup || resumingTask) return;
    setResumingTask(true);
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.resumeTask(gid);
      await loadBundle(gid);
      toast("任务已继续，AI 正在生成", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "继续任务失败", "error");
    } finally {
      setResumingTask(false);
    }
  };

  const handleRetryTask = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.retryTask(activeGroup.group_id);
      await loadBundle(activeGroup.group_id);
      toast("正在重新执行…", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "重试失败", "error");
    }
  };

  const handleRenameTask = async (newName: string) => {
    if (!activeGroup) return;
    try {
      const res = await aiTeamApi.updateTaskSettings(activeGroup.group_id, {
        name: newName,
      });
      applyOverviewSnapshot(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : "重命名失败", "error");
    }
  };

  const handleUpdateTaskRoles = async (
    memberAgentIds: string[],
    options?: {
      resumeAfterSave?: boolean;
      roleEngines?: Record<string, AiTeamRoleEngineSpec>;
    },
  ) => {
    if (!activeGroup) return;
    const gid = activeGroup.group_id;
    try {
      const res = await aiTeamApi.updateTaskSettings(gid, {
        member_agent_ids: memberAgentIds,
        role_engines: options?.roleEngines,
      });
      applyOverviewSnapshot(res);
      if (options?.resumeAfterSave) {
        setResumingTask(true);
        try {
          await aiTeamApi.resumeTask(gid);
          await loadBundle(gid);
          toast("已更新 AI 分工并继续执行", "success");
        } finally {
          setResumingTask(false);
        }
      } else {
        toast(
          activeGroup.pipeline_stage === "paused"
            ? "已更新本任务 AI 分工，点「继续任务」即可按新分工执行"
            : "已更新本任务 AI 分工，下次修订或重试时生效",
          "success",
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "调整 AI 分工失败", "error");
      throw err;
    }
  };

  const handleArchiveToggle = async (archived: boolean) => {
    if (!activeGroup) return;
    const gid = activeGroup.group_id;
    try {
      await aiTeamApi.archiveTask(gid, archived);
      toast(archived ? "已归档任务" : "已取消归档", "info", {
        label: "撤销",
        onClick: () => {
          void aiTeamApi
            .archiveTask(gid, !archived)
            .then(() => loadBundle(gid));
        },
      });
      if (archived && !showArchived) {
        returnToBoard(Boolean(urlGroupId));
        await loadBundle(null);
      } else {
        await loadBundle(gid);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "归档失败", "error");
    }
  };

  const handleDeleteTask = async () => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.deleteTask(activeGroup.group_id);
      returnToBoard(Boolean(urlGroupId));
      await loadBundle(null);
      toast("已删除任务", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除任务失败", "error");
    }
  };

  return {
    sendingMsg,
    approvingTask,
    pausingTask,
    resumingTask,
    handleSendTaskMessage,
    handleSubmitRevision,
    handleAdoptQaAsRevision,
    handleConfirmApprovedWithPlan,
    handleStartExecNow,
    handleCancelExecCountdown,
    handleEmergencyStopExec,
    handleRollbackExec,
    handleBindTaskCodeSource,
    handlePauseTask,
    handleResumeTask,
    handleRetryTask,
    handleRenameTask,
    handleUpdateTaskRoles,
    handleArchiveToggle,
    handleDeleteTask,
  };
}

export type TaskLifecycleActionsController = ReturnType<
  typeof useTaskLifecycleActions
>;
