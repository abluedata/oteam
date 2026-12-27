import { useMemo, useState } from "react";
import { Image, Button } from "antd";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import {
  dispatchLabel,
  dispatchOutcome,
} from "../../../pages/Chat/utils/dispatchOutcome";
import { builtinToolIcon } from "../../../utils/builtinToolIcons";
import {
  collectToolMediaFromToolData,
  parseStructuredToolOutput,
} from "../../../utils/toolMediaBlocks";
import { formatToolArguments } from "../../../utils/formatToolArguments";
import {
  useToolDisplayNames,
  deferredCallTargetName,
  resolveDeferredToolLabel,
  resolveToolLabel,
} from "../../../pages/Chat/hooks/toolDisplayNames";
import {
  buildAcpPermissionRespondMessage,
  parseAcpPermissionPrompt,
} from "../../../utils/parseAcpPermission";
import { MessageFileCard } from "../../../pages/Chat/components/MessageFileCard";
import { parseKnowledgeCitations } from "../../../utils/parseKnowledgeCitations";
import styles from "../../../pages/Chat/index.module.less";
import type { ToolRenderProps } from "../types";
import localStyles from "./DefaultToolRenderer.module.less";

function hasDisplayableArgs(formattedArgs: string): boolean {
  const trimmed = formattedArgs.trim();
  if (!trimmed) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || parsed === "") return false;
    if (Array.isArray(parsed)) return parsed.length > 0;
    if (typeof parsed === "object") return Object.keys(parsed).length > 0;
    return true;
  } catch {
    return trimmed !== "{}";
  }
}

function ImageGallery({
  images,
}: {
  images: Array<{ url: string; filename?: string }>;
}) {
  return (
    <Image.PreviewGroup>
      {images.map((img, idx) => (
        <Image
          key={`${img.url}-${idx}`}
          src={img.url}
          alt={img.filename || "image"}
          style={{ maxWidth: 200, maxHeight: 160, objectFit: "cover" }}
        />
      ))}
    </Image.PreviewGroup>
  );
}

/**
 * Built-in fallback: collapsible tool chrome + media / text / ACP permission.
 * Preserves prior ``ToolDetailsInline`` behavior for tools without a plugin UI.
 */
export function DefaultToolRenderer({
  toolName,
  pluginId,
  displayName: displayNameProp,
  args,
  output,
  status,
  isStreaming,
  hideMediaPreview = false,
  onAcpPermissionSelect,
  agentId = null,
  textFallback,
  data,
}: ToolRenderProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const displayName = useToolDisplayNames();

  const toolData = useMemo(
    () => ({
      name: toolName,
      arguments:
        typeof args === "string"
          ? args
          : args !== undefined
          ? JSON.stringify(args)
          : undefined,
      output,
    }),
    [toolName, args, output],
  );

  const structuredOutput = useMemo(() => {
    const parsed = parseStructuredToolOutput(toolData.output, agentId);
    const media = collectToolMediaFromToolData(toolData, agentId);
    return {
      images: media.images,
      videos: media.videos,
      files: parsed.files,
      textOutput: parsed.textOutput,
    };
  }, [toolData, agentId]);

  const formattedArgs = useMemo(
    () => formatToolArguments(toolData.arguments || ""),
    [toolData.arguments],
  );

  const hasMediaPreview =
    structuredOutput.images.length > 0 || structuredOutput.videos.length > 0;
  const hasAnyMedia = hasMediaPreview || structuredOutput.files.length > 0;
  // A media-only envelope is not a text result.
  const rawText =
    structuredOutput.textOutput ||
    textFallback ||
    (typeof data === "string" && data !== toolData.output ? data : "") ||
    (!hasAnyMedia && toolData.output) ||
    "";
  let formattedOutput = parseKnowledgeCitations(rawText).text;
  if (/^\s*[[{]/.test(formattedOutput)) {
    try {
      formattedOutput = JSON.stringify(JSON.parse(formattedOutput), null, 2);
    } catch {
      // Partial JSON and plain text remain readable as-is.
    }
  }

  const hasResult = toolData.output !== undefined;
  const stopped = status === "cancelled";
  const completed =
    status === "done" ||
    status === "error" ||
    hasResult ||
    (!isStreaming && hasMediaPreview);
  const running =
    !stopped && !completed && (status === "running" || isStreaming);
  const showArgsSection = hasDisplayableArgs(formattedArgs);
  const hasTextResult = formattedOutput.trim().length > 0;
  const showMediaFallback = !hasTextResult && hasAnyMedia && hideMediaPreview;
  const showResultSection = hasTextResult || showMediaFallback;
  const acpPermission = useMemo(
    () =>
      toolName === "acp_runner"
        ? parseAcpPermissionPrompt(toolData.output, toolData.arguments)
        : null,
    [toolData.arguments, toolName, toolData.output],
  );
  const showAcpPermission = Boolean(
    acpPermission && onAcpPermissionSelect && !isStreaming,
  );
  const hasDetails = showArgsSection || showResultSection || showAcpPermission;
  const isExpanded = hasDetails && expanded;
  const outcome =
    status === "done"
      ? dispatchOutcome({ ...toolData, pluginId })?.state
      : undefined;
  const statusLabel = outcome
    ? dispatchLabel(outcome, t)
    : status === "error"
    ? t("chat.toolFailed", "Failed")
    : stopped
    ? t("chat.toolStopped", "Stopped")
    : completed
    ? t("common.done", "Done")
    : running
    ? t("common.running", "Running")
    : t("common.pending", "Pending");
  const deferredLabel = resolveDeferredToolLabel(toolName, args, displayName);
  const deferredTarget = deferredCallTargetName(args);
  const ToolIcon = builtinToolIcon(
    deferredLabel && deferredTarget ? deferredTarget : toolName,
  );

  const summaryContent = (
    <>
      <span
        className={styles.inlineToolIcon}
        aria-label={t("chatUsage.tool", "Tool")}
      >
        <ToolIcon size={14} strokeWidth={2.2} aria-hidden />
      </span>
      <code className={styles.inlineToolName}>
        {deferredLabel ??
          resolveToolLabel(toolName, displayNameProp, displayName)}
      </code>
      {running ? (
        <span className={styles.inlineToolLiveDots} aria-hidden>
          <span className={styles.thinkingDot} />
          <span className={styles.thinkingDot} />
          <span className={styles.thinkingDot} />
        </span>
      ) : null}
      <span
        className={styles.inlineToolStatus}
        data-status={outcome ?? status}
        aria-live="polite"
      >
        {statusLabel}
      </span>
    </>
  );

  return (
    <div className={styles.inlineToolBlock}>
      {hasDetails ? (
        <button
          type="button"
          className={cx(
            styles.inlineToolSummary,
            running && styles.inlineToolSummaryRunning,
          )}
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={isExpanded}
          aria-busy={running || undefined}
        >
          {summaryContent}
          <ChevronRight
            size={14}
            className={cx(
              styles.inlineToolChevron,
              isExpanded && styles.inlineToolChevronOpen,
            )}
          />
        </button>
      ) : (
        <div
          className={cx(
            styles.inlineToolSummary,
            running && styles.inlineToolSummaryRunning,
            localStyles.staticSummary,
            running && localStyles.staticSummaryRunning,
          )}
          data-static="true"
          aria-busy={running || undefined}
        >
          {summaryContent}
        </div>
      )}

      {!hideMediaPreview && structuredOutput.images.length > 0 && (
        <div className={styles.inlineToolMediaPreview}>
          <ImageGallery images={structuredOutput.images} />
        </div>
      )}
      {!hideMediaPreview && structuredOutput.videos.length > 0 && (
        <div className={styles.inlineToolMediaPreview}>
          {structuredOutput.videos.map((video, idx) => (
            <video
              key={`${video.url}-${idx}`}
              className={styles.toolMediaVideo}
              src={video.url}
              controls
              preload="metadata"
              playsInline
            />
          ))}
        </div>
      )}
      {!hideMediaPreview && structuredOutput.files.length > 0 && (
        <div className={styles.inlineToolMediaPreview}>
          <div className={styles.messageFiles}>
            {structuredOutput.files.map((file, idx) => (
              <MessageFileCard
                key={`${file.url}-${idx}`}
                url={file.url}
                filename={file.filename}
                agentId={agentId}
              />
            ))}
          </div>
        </div>
      )}

      {isExpanded && (
        <div className={styles.inlineToolDetails}>
          {showArgsSection && (
            <div className={styles.inlineToolSection}>
              <div className={styles.inlineToolSectionLabel}>
                {t("chatUsage.arguments", "Arguments")}
              </div>
              <pre className={styles.inlineToolCode}>{formattedArgs}</pre>
            </div>
          )}
          {showResultSection && (
            <div className={styles.inlineToolSection}>
              <div className={styles.inlineToolSectionLabel}>
                {t("chatUsage.result", "Result")}
              </div>
              {hasTextResult ? (
                <pre className={styles.inlineToolCode}>{formattedOutput}</pre>
              ) : (
                <pre className={styles.inlineToolCode}>
                  [{t("chatUsage.mediaOutput", "Media output")}]
                </pre>
              )}
            </div>
          )}
          {showAcpPermission && acpPermission && onAcpPermissionSelect && (
            <div className={styles.inlineToolSection}>
              <div className={styles.inlineToolSectionLabel}>
                {t("acp.chatPermissionTitle", "外部 Agent 需要权限确认")}
              </div>
              <p className={styles.inlineToolHint}>{acpPermission.title}</p>
              <div className={styles.acpPermissionActions}>
                {acpPermission.options.map((opt) => (
                  <Button
                    key={opt.id}
                    size="small"
                    type="default"
                    onClick={() =>
                      onAcpPermissionSelect(
                        buildAcpPermissionRespondMessage(
                          acpPermission.runner,
                          opt.id,
                        ),
                      )
                    }
                  >
                    {opt.title}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
