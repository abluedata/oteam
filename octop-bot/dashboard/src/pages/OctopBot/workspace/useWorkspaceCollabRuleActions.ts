import {
  aiTeamApi,
  type AiTeamExperience,
  type AiTeamOverview,
  type AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import type { TourStepId } from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";

interface UseWorkspaceCollabRuleActionsParams {
  activeGroup: AiTeamTaskSummary | null;
  activeTeamId: string | null;
  currentUserName: string;
  toast: ToastFn;
  loadBundle: (
    gid?: string | null,
    tid?: string | null,
    includeArchivedOverride?: boolean,
    strictUrlTarget?: boolean,
  ) => Promise<AiTeamOverview | null>;
  applyOverviewSnapshot: (next: AiTeamOverview) => void;
  returnToBoard: (notifyNav?: boolean) => void;
  onSelectTask: (gid: string) => void;
  onCloseTransferApproverModal: () => void;
  markTourStepDone: (stepId: TourStepId, advanceToStepId?: TourStepId) => void;
}

export function useWorkspaceCollabRuleActions(
  params: UseWorkspaceCollabRuleActionsParams,
) {
  const {
    activeGroup,
    activeTeamId,
    currentUserName,
    toast,
    loadBundle,
    applyOverviewSnapshot,
    returnToBoard,
    onSelectTask,
    onCloseTransferApproverModal,
    markTourStepDone,
  } = params;

  const handleQuickConfirmCollaborator = async (gid: string) => {
    try {
      await aiTeamApi.manageCollaborator(gid, { action: "confirm" });
      markTourStepDone("confirm_approve");
      await loadBundle(activeGroup?.group_id ?? undefined);
      toast("已确认你负责的部分没问题 ✓", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "确认失败", "error");
    }
  };

  const handleInviteCollaborator = async (targetUserId: number) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.manageCollaborator(activeGroup.group_id, {
        action: "add",
        user_id: targetUserId,
      });
      await loadBundle(activeGroup.group_id);
      toast("已邀请同事参与修改和确认", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "邀请失败", "error");
    }
  };

  const handleRemoveCollaborator = async (targetUserId: number) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.manageCollaborator(activeGroup.group_id, {
        action: "remove",
        user_id: targetUserId,
      });
      await loadBundle(activeGroup.group_id);
      toast("已移出参与人名单", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "移除失败", "error");
    }
  };

  const handleSetApprover = async (targetUserId: number) => {
    if (!activeGroup) return;
    try {
      const res = await aiTeamApi.setApprover(
        activeGroup.group_id,
        targetUserId,
      );
      onCloseTransferApproverModal();
      await loadBundle(activeGroup.group_id);
      toast(`已指定 ${res.approver_name} 作为最终确认人`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "指定失败", "error");
    }
  };

  const handleResolveConflict = async (chosenOption: string) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.resolveConflict(activeGroup.group_id, chosenOption);
      await loadBundle(activeGroup.group_id);
      toast("意见已统一，AI 正在更新方案…", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "处理失败", "error");
    }
  };

  const handleReplyHumanRequest = async (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => {
    try {
      const res = await aiTeamApi.replyHumanRequest(requestId, {
        answer,
        save_as_rule: saveAsRule,
      });
      if (saveAsRule) markTourStepDone("team_rules");
      await loadBundle(activeGroup?.group_id ?? undefined);
      if (res.auto_rerun_error) {
        toast(
          `答复已保存，请检查执行引擎后手动继续：${res.auto_rerun_error}`,
          "warn",
          res.group_id
            ? {
                label: "前往任务 →",
                onClick: () => onSelectTask(res.group_id),
              }
            : undefined,
        );
      } else {
        toast(
          saveAsRule
            ? "已答复并记为团队要求，AI 正在自动修改方案"
            : "已答复，AI 正在自动修改方案",
          "success",
          res.group_id
            ? {
                label: "查看改稿 →",
                onClick: () => onSelectTask(res.group_id),
              }
            : undefined,
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "答复失败", "error");
    }
  };

  const handleCreateHumanRequest = async (
    targetUserId: number,
    question: string,
  ) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.createHumanRequest({
        group_id: activeGroup.group_id,
        target_user_id: targetUserId,
        question,
      });
      await loadBundle(activeGroup.group_id);
      toast("已发给同事确认，会出现在他的「待你处理」中", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "发送问题失败", "error");
    }
  };

  const handleSyncStaleRequirement = async (reqId: string) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.syncRequirement(activeGroup.group_id, reqId);
      await loadBundle(activeGroup.group_id);
      toast("正在按最新团队要求自动改一版…", "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "同步失败", "error");
    }
  };

  const handleManageReqRef = async (
    action: "attach" | "detach",
    reqId: string,
  ) => {
    if (!activeGroup) return;
    try {
      await aiTeamApi.manageRequirementRef(activeGroup.group_id, action, reqId);
      await loadBundle(activeGroup.group_id);
      toast(
        action === "attach"
          ? "已加入本任务参考要求"
          : "本次任务不再参考这条要求",
        "info",
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleDisableExperience = async (exp: AiTeamExperience) => {
    const gid = activeGroup?.group_id;
    await aiTeamApi.disableExperience(exp.exp_id);
    await loadBundle(gid);
    toast(`已停用经验「${exp.title}」`, "info", {
      label: "撤销",
      onClick: () => {
        void aiTeamApi
          .publishExperience(exp.exp_id, {})
          .then(() => loadBundle(gid));
      },
    });
  };

  const handleSaveRememberedExperience = async (
    sourceGroupId: string | undefined,
    sentence: string,
  ) => {
    await aiTeamApi.createExperience({
      title: sentence.slice(0, 20),
      statement: sentence,
      source_group_id: sourceGroupId,
      team_id: activeTeamId,
    });
    await loadBundle(sourceGroupId);
    markTourStepDone("team_rules");
    toast(`已记为 ${currentUserName} 总结的经验！`, "success");
  };

  const handleResetDemo = () => {
    void aiTeamApi
      .seedDemo()
      .then((res) => {
        applyOverviewSnapshot(res);
        returnToBoard(false);
        toast("已恢复默认组织示例", "success");
      })
      .catch((e) =>
        toast(e instanceof Error ? e.message : "重置失败", "error"),
      );
  };

  return {
    handleQuickConfirmCollaborator,
    handleInviteCollaborator,
    handleRemoveCollaborator,
    handleSetApprover,
    handleResolveConflict,
    handleReplyHumanRequest,
    handleCreateHumanRequest,
    handleSyncStaleRequirement,
    handleManageReqRef,
    handleDisableExperience,
    handleSaveRememberedExperience,
    handleResetDemo,
  };
}

export type WorkspaceCollabRuleActionsController = ReturnType<
  typeof useWorkspaceCollabRuleActions
>;
