import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox, Input, Modal, Select, Space, Tag } from "antd";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import {
  aiTeamApi,
  type AiTeamAvailableRole,
  type AiTeamCodeSource,
  type AiTeamUser,
} from "../../../api/modules/octopBot";
import type { CodeSourceSelection } from "../aiTeam/CodeSourcePicker";
import { extractTaskTitle, STARTER_EXAMPLES } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";
import {
  formatCombinedAttachmentText,
  MAX_TASK_ATTACH_COUNT,
  MAX_TASK_INPUT_CHARS,
  movePipelineRoleId,
  parseUploadedTaskFile,
  resolveDefaultNewTaskRoleIds,
  resolveTaskInputDocName,
  togglePipelineRoleId,
  type TaskUploadedDoc,
  type ToastFn,
} from "./modalHelpers";
import { NewTaskComposerSection } from "./NewTaskComposerSection";

export interface NewTaskModalPrefill {
  name?: string;
  goal?: string;
  input_content?: string;
}

export interface NewTaskModalProps {
  open: boolean;
  onClose: () => void;
  currentUserId?: number;
  users?: AiTeamUser[];
  availableRoles: AiTeamAvailableRole[];
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  activeTeamId?: string | null;
  prefill?: NewTaskModalPrefill | null;
  onCreated: (bundle: Awaited<ReturnType<typeof aiTeamApi.createTask>>) => void;
  toast: ToastFn;
}

export function NewTaskModal({
  open,
  onClose,
  currentUserId,
  users = [],
  availableRoles,
  codeSources,
  onCodeSourcesChanged,
  activeTeamId,
  prefill,
  onCreated,
  toast,
}: NewTaskModalProps) {
  const { t } = useTranslation();
  const [promptText, setPromptText] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [attachFiles, setAttachFiles] = useState<TaskUploadedDoc[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [approverId, setApproverId] = useState<number>(currentUserId || 0);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([
    "ai-planner",
    "ai-executor",
    "ai-checker",
  ]);
  const [codeSelection, setCodeSelection] =
    useState<CodeSourceSelection | null>(null);
  const [codeHintDismissed, setCodeHintDismissed] = useState(false);
  const [codePickerOpenSignal, setCodePickerOpenSignal] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const draftEpochRef = useRef(0);
  const uploadingFiles = uploadingCount > 0;

  useEffect(() => {
    draftEpochRef.current += 1;
    if (!open) {
      setUploadingCount(0);
      return;
    }
    setPromptText(prefill?.goal || prefill?.input_content || "");
    setCustomTitle(prefill?.name || "");
    setAttachFiles([]);
    setUploadingCount(0);
    setApproverId(currentUserId || users[0]?.id || 0);
    setCodeSelection(null);
    setCodeHintDismissed(false);
    setCodePickerOpenSignal(0);
    setAdvancedOpen(false);
    setSelectedRoleIds(resolveDefaultNewTaskRoleIds(availableRoles));
  }, [open, prefill, currentUserId, users, availableRoles]);

  const toggleRole = (aid: string) => {
    setSelectedRoleIds((prev) => togglePipelineRoleId(prev, aid, 0));
  };

  const moveRole = (idx: number, delta: -1 | 1) => {
    setSelectedRoleIds((prev) => movePipelineRoleId(prev, idx, delta));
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
        setAttachFiles((prev) => [...prev, ...parsedDocs]);
      }
    } finally {
      if (draftEpochRef.current === epoch) {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    }
  };

  const handleSubmit = async () => {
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
    setSubmitting(true);
    try {
      const res = await aiTeamApi.createTask({
        name: title,
        goal: raw,
        input_doc_name: inputDocName,
        input_content: combinedAttachmentText,
        approver_user_id: approverId || undefined,
        team_id: activeTeamId || undefined,
        member_agent_ids:
          selectedRoleIds.length > 0 ? selectedRoleIds : undefined,
        code_source_id: codeSelection?.source_id || undefined,
        code_branch: codeSelection?.branch || undefined,
        code_subdirectory: codeSelection?.subdirectory || undefined,
      });
      toast(`已交给 AI 团队处理「${title}」`, "success");
      onCreated(res);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "创建任务失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const roleMap = new Map(availableRoles.map((r) => [r.agent_id, r]));

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={() => void handleSubmit()}
      okButtonProps={{ disabled: uploadingFiles || overCharLimit }}
      confirmLoading={submitting}
      title="把一件事交给 AI 团队"
      okText="交给 AI 团队"
      width={620}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div style={{ fontSize: 12.5, color: "var(--fn-text-secondary)" }}>
          提出需求后，AI
          会自动邀请相关同事一起修改和确认（也可指定他人最终确认），大家确认前不会自己直接通过。
        </div>

        <NewTaskComposerSection
          open={open}
          activeTeamId={activeTeamId}
          promptText={promptText}
          onPromptTextChange={setPromptText}
          attachFiles={attachFiles}
          onRemoveAttachFile={(id) =>
            setAttachFiles((prev) => prev.filter((item) => item.id !== id))
          }
          onIngestFiles={(files) => void ingestFiles(files)}
          combinedCharCount={combinedAttachmentText.length}
          overCharLimit={overCharLimit}
          uploadingFiles={uploadingFiles}
          submitting={submitting}
          codeSelection={codeSelection}
          onCodeSelectionChange={setCodeSelection}
          codeSources={codeSources}
          onCodeSourcesChanged={onCodeSourcesChanged}
          codeHintDismissed={codeHintDismissed}
          onDismissCodeHint={() => setCodeHintDismissed(true)}
          codePickerOpenSignal={codePickerOpenSignal}
          onRequestOpenCodePicker={() => setCodePickerOpenSignal((n) => n + 1)}
          toast={toast}
        />

        {users.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
            }}
          >
            <Select
              size="small"
              style={{ minWidth: 260 }}
              value={approverId || users[0]?.id}
              onChange={(val) => setApproverId(val)}
              options={users.map((u) => {
                const uname = u.display_name || u.username;
                const isMe = u.id === currentUserId;
                return {
                  value: u.id,
                  label: `最终确认：${uname}（${
                    isMe ? "同事确认后我来通过" : "指定由他最终确认"
                  }）`,
                };
              })}
            />
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 12, color: "var(--fn-text-tertiary)" }}>
            点一个示例可快速填入：
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {STARTER_EXAMPLES.map((ex) => (
              <button
                key={ex.id}
                type="button"
                className={styles.miniBtn}
                onClick={() => setPromptText(ex.prompt)}
              >
                {ex.title}
              </button>
            ))}
          </div>
        </div>

        <div
          style={{
            borderRadius: 10,
            border: "1px solid var(--fn-border-primary, #e5e7eb)",
            background: "var(--fn-bg-secondary, #f7f8fa)",
            overflow: "hidden",
          }}
        >
          <button
            type="button"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((v) => !v)}
            style={{
              width: "100%",
              padding: "8px 12px",
              border: "none",
              background: "transparent",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: 12,
              fontWeight: 600,
              color: "var(--fn-text-secondary, #4b5563)",
              cursor: "pointer",
            }}
          >
            <span
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <ChevronRight
                size={13}
                style={{
                  transform: advancedOpen ? "rotate(90deg)" : "rotate(0deg)",
                  transition: "transform 180ms ease",
                }}
              />
              可选设置（自定义任务标题 / 调整 AI 成员顺序）
            </span>
            <span style={{ color: "var(--fn-color-brand, #4f46e5)" }}>
              {advancedOpen ? "收起" : "展开"}
            </span>
          </button>

          {advancedOpen && (
            <div
              style={{
                padding: "10px 12px 12px",
                borderTop: "1px solid var(--fn-border-secondary, #f3f4f6)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontSize: 12, marginBottom: 4 }}>
                  自定义任务标题（留空则自动根据内容提炼）
                </div>
                <Input
                  placeholder="例如：客户 A 会员积分系统方案"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 12, marginBottom: 6 }}>
                  参与的 AI 成员及顺序（已选 {selectedRoleIds.length} 个）
                </div>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 6,
                    marginBottom: 8,
                  }}
                >
                  {availableRoles.map((r) => (
                    <Checkbox
                      key={r.agent_id}
                      checked={selectedRoleIds.includes(r.agent_id)}
                      onChange={() => toggleRole(r.agent_id)}
                    >
                      {r.name}
                    </Checkbox>
                  ))}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {selectedRoleIds.map((aid, idx) => (
                    <Tag
                      key={aid}
                      color="blue"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <span>
                        {idx + 1}. {roleMap.get(aid)?.name || aid}
                      </span>
                      <ArrowUp
                        size={12}
                        style={{ cursor: "pointer" }}
                        onClick={() => moveRole(idx, -1)}
                      />
                      <ArrowDown
                        size={12}
                        style={{ cursor: "pointer" }}
                        onClick={() => moveRole(idx, 1)}
                      />
                    </Tag>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </Space>
    </Modal>
  );
}
