import { useEffect, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Space, Tag } from "antd";
import { Paperclip } from "lucide-react";
import type { AiTeamCodeSource } from "../../../api/modules/octopBot";
import {
  CodeSourcePicker,
  looksLikeCodeTask,
  type CodeSourceSelection,
} from "../aiTeam/CodeSourcePicker";
import codePickerStyles from "../aiTeam/CodeSourcePicker.module.less";
import styles from "../AiTeamWorkspace.module.less";
import {
  MAX_TASK_INPUT_CHARS,
  TASK_FILE_ACCEPT,
  type TaskUploadedDoc,
  type ToastFn,
} from "./modalHelpers";

export interface NewTaskComposerSectionProps {
  open: boolean;
  activeTeamId?: string | null;
  promptText: string;
  onPromptTextChange: (next: string) => void;
  attachFiles: TaskUploadedDoc[];
  onRemoveAttachFile: (id: string) => void;
  onIngestFiles: (files: File[]) => void;
  combinedCharCount: number;
  overCharLimit: boolean;
  uploadingFiles: boolean;
  submitting: boolean;
  codeSelection: CodeSourceSelection | null;
  onCodeSelectionChange: (sel: CodeSourceSelection | null) => void;
  codeSources?: AiTeamCodeSource[];
  onCodeSourcesChanged?: (items: AiTeamCodeSource[]) => void;
  codeHintDismissed: boolean;
  onDismissCodeHint: () => void;
  codePickerOpenSignal: number;
  onRequestOpenCodePicker: () => void;
  hideCodePicker?: boolean;
  toast: ToastFn;
}

export function NewTaskComposerSection({
  open,
  activeTeamId,
  promptText,
  onPromptTextChange,
  attachFiles,
  onRemoveAttachFile,
  onIngestFiles,
  combinedCharCount,
  overCharLimit,
  uploadingFiles,
  submitting,
  codeSelection,
  onCodeSelectionChange,
  codeSources,
  onCodeSourcesChanged,
  codeHintDismissed,
  onDismissCodeHint,
  codePickerOpenSignal,
  onRequestOpenCodePicker,
  hideCodePicker = false,
  toast,
}: NewTaskComposerSectionProps) {
  const { t } = useTranslation();
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    setDragActive(false);
  }, [open]);

  const handleFile = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    onIngestFiles(files);
  };

  return (
    <>
      <div
        data-testid="new-task-composer-box"
        onDragEnter={(e) => {
          if (e.dataTransfer?.types?.includes("Files")) {
            e.preventDefault();
            setDragActive(true);
          }
        }}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes("Files")) {
            e.preventDefault();
            if (!dragActive) setDragActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragActive(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const dropped = Array.from(e.dataTransfer?.files ?? []);
          if (dropped.length > 0) {
            onIngestFiles(dropped);
          }
        }}
        style={{
          borderRadius: 12,
          border: dragActive
            ? "1.5px dashed var(--fn-color-brand, #4f46e5)"
            : overCharLimit
            ? "1px solid #ef4444"
            : "1px solid var(--fn-border-primary, #d9d9d9)",
          background: dragActive
            ? "rgba(79, 70, 229, 0.04)"
            : "var(--fn-bg-elevated, #ffffff)",
          padding: "8px 10px",
          transition: "border-color 150ms ease, background 150ms ease",
        }}
      >
        <Input.TextArea
          rows={4}
          variant="borderless"
          style={{ padding: "2px 2px 6px", resize: "vertical" }}
          placeholder={t(
            "aiTeamModal.taskGoalPlaceholder",
            "说说要做什么、给谁看、有哪些必须满足的要求……支持直接拖入或粘贴文件到此处上传",
          )}
          value={promptText}
          onChange={(e) => onPromptTextChange(e.target.value)}
          onPaste={(e) => {
            const pastedFiles = Array.from(e.clipboardData?.files ?? []);
            if (pastedFiles.length > 0) {
              e.preventDefault();
              onIngestFiles(pastedFiles);
            }
          }}
        />

        {attachFiles.length > 0 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              padding: "4px 2px 6px",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {attachFiles.map((f) => (
                <Tag
                  key={f.id}
                  closable={!uploadingFiles && !submitting}
                  color="processing"
                  style={{
                    margin: 0,
                    maxWidth: "100%",
                    whiteSpace: "normal",
                    overflowWrap: "anywhere",
                  }}
                  onClose={() => onRemoveAttachFile(f.id)}
                >
                  📎 {f.name}（
                  {t("aiTeamModal.charCountLabel", {
                    count: f.content.length,
                    defaultValue: `${f.content.length} 字`,
                  })}
                  {f.truncated
                    ? ` · ${t("aiTeamModal.truncatedBadge", "已截断")}`
                    : ""}
                  ）
                </Tag>
              ))}
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: overCharLimit
                  ? "#dc2626"
                  : "var(--fn-text-tertiary, #5b6678)",
              }}
            >
              {overCharLimit
                ? t("aiTeamModal.totalCharsExceededHint", {
                    files: attachFiles.length,
                    current: combinedCharCount,
                    max: MAX_TASK_INPUT_CHARS,
                    defaultValue: `已上传 ${attachFiles.length} 份文件，合计 ${combinedCharCount} / ${MAX_TASK_INPUT_CHARS} 字（超出上限，请先移除部分文件）`,
                  })
                : t("aiTeamModal.totalCharsSummary", {
                    files: attachFiles.length,
                    current: combinedCharCount,
                    max: MAX_TASK_INPUT_CHARS,
                    defaultValue: `共 ${attachFiles.length} 份文件 · 合计 ${combinedCharCount} / ${MAX_TASK_INPUT_CHARS} 字`,
                  })}
            </div>
          </div>
        )}

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
            paddingTop: 6,
            borderTop: "1px solid var(--fn-border-secondary, #f3f4f6)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              minWidth: 0,
              maxWidth: "100%",
              gap: 6,
            }}
          >
            <label
              className={`${styles.iconChipBtn} ${styles.uploadFileChip}`}
              style={{
                cursor: uploadingFiles ? "not-allowed" : "pointer",
                opacity: uploadingFiles ? 0.65 : 1,
              }}
            >
              <Paperclip size={13} />
              <span>
                {uploadingFiles
                  ? t("aiTeamModal.parsingFiles", "正在解析文件…")
                  : t(
                      "aiTeamModal.uploadFilesBtn",
                      "上传文件（支持 PDF / Word / Excel / PPTX / MD / TXT / CSV）",
                    )}
              </span>
              <input
                type="file"
                multiple
                disabled={uploadingFiles || submitting}
                accept={TASK_FILE_ACCEPT}
                style={{ display: "none" }}
                onChange={handleFile}
              />
            </label>

            {!hideCodePicker && (
              <CodeSourcePicker
                activeTeamId={activeTeamId}
                value={codeSelection}
                sources={codeSources}
                onSourcesChanged={onCodeSourcesChanged}
                onChange={onCodeSelectionChange}
                allowQuickClear
                disabled={submitting}
                openSignal={codePickerOpenSignal}
                toast={toast}
              />
            )}
          </div>

          <span
            style={{
              fontSize: 11.5,
              color: dragActive
                ? "var(--fn-color-brand, #4f46e5)"
                : "var(--fn-text-tertiary, #5b6678)",
            }}
          >
            {dragActive
              ? t("aiTeamModal.dropReleaseHint", "松开鼠标即可上传文件")
              : t("aiTeamModal.dropOrPasteHint", "可拖拽或粘贴文件到框内")}
          </span>
        </div>
      </div>

      {!hideCodePicker &&
        !codeSelection &&
        !codeHintDismissed &&
        looksLikeCodeTask(promptText) && (
          <div
            className={codePickerStyles.codeHintBanner}
            data-testid="new-task-code-intent-hint"
          >
            <span>
              检测到这可能是研发任务。关联代码后，AI
              才能读取项目结构和所选分支；不关联也可继续。
            </span>
            <Space size={6}>
              <Button
                size="small"
                type="primary"
                ghost
                onClick={onRequestOpenCodePicker}
              >
                选择代码项目
              </Button>
              <Button size="small" type="text" onClick={onDismissCodeHint}>
                暂不关联
              </Button>
            </Space>
          </div>
        )}
    </>
  );
}
