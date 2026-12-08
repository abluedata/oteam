import { useState } from "react";
import { Folder, GitBranch, Server } from "lucide-react";
import type {
  AiTeamHumanRequest,
  AiTeamTaskSummary,
} from "../../../../api/modules/octopBot";
import { avatarColorForUser, initialForName } from "../../aiTeamUtils";
import styles from "../../AiTeamWorkspace.module.less";
import codeStyles from "../CodeSourcePicker.module.less";

export function BoardCodeBadge({
  codeSource,
}: {
  codeSource?: AiTeamTaskSummary["code_source"];
}) {
  if (!codeSource) return null;
  const titleParts = [`代码项目：${codeSource.name}`];
  if (codeSource.branch) titleParts.push(`分支：${codeSource.branch}`);
  if (codeSource.subdirectory) {
    titleParts.push(`范围：${codeSource.subdirectory}`);
  }
  return (
    <span
      className={codeStyles.boardCodeChip}
      data-testid="board-code-badge"
      title={titleParts.join("；")}
    >
      {codeSource.source_type === "local_dir" ? (
        <Folder size={11} />
      ) : codeSource.source_type === "server_dir" ? (
        <Server size={11} />
      ) : (
        <GitBranch size={11} />
      )}
      <span>
        {codeSource.name}
        {codeSource.branch ? ` · ${codeSource.branch}` : ""}
      </span>
    </span>
  );
}

export function HumanAvatar({
  userId,
  name,
  roleTitle,
  size = "sm",
}: {
  userId?: number | null;
  name?: string;
  roleTitle?: string;
  size?: "sm" | "md" | "lg";
}) {
  const cls =
    size === "sm"
      ? styles.hAvatarSm
      : size === "lg"
      ? styles.hAvatarLg
      : styles.hAvatar;
  return (
    <span
      className={cls}
      style={{ background: avatarColorForUser(userId, name) }}
      title={roleTitle ? `${name || "成员"} · ${roleTitle}` : name || "成员"}
    >
      {initialForName(name)}
    </span>
  );
}

export interface DecisionRequestCardProps {
  req: AiTeamHumanRequest;
  inFeed?: boolean;
  canSaveAsRule?: boolean;
  onOpenTask?: (groupId: string) => void;
  onReply: (
    requestId: string,
    answer: string,
    saveAsRule: boolean,
  ) => Promise<void>;
}

export function DecisionRequestCard({
  req,
  inFeed = false,
  canSaveAsRule = true,
  onOpenTask,
  onReply,
}: DecisionRequestCardProps) {
  const [customAns, setCustomAns] = useState("");
  const [saveAsRule, setSaveAsRule] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const submitAnswer = async (val: string) => {
    const clean = val.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await onReply(req.request_id, clean, canSaveAsRule ? saveAsRule : false);
      setCustomAns("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={styles.boardCardStatic}
      style={inFeed ? { maxWidth: 640 } : undefined}
    >
      <div className={styles.boardCardAccent} />
      <div className={styles.boardCardBody}>
        <div className={styles.boardCardHead}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              fontSize: 12.5,
              color: "var(--text-secondary)",
              minWidth: 0,
            }}
          >
            <HumanAvatar userId={req.from_user_id} name={req.from_user_name} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              <strong style={{ color: "var(--text-primary)" }}>
                {req.from_user_name}
              </strong>
              {req.task_title
                ? ` 的《${req.task_title}》请你确认`
                : " 请你确认"}
            </span>
          </div>
          {!inFeed && onOpenTask && (
            <button
              type="button"
              className={styles.iconChipBtn}
              onClick={() => onOpenTask(req.group_id)}
            >
              看任务 ›
            </button>
          )}
        </div>

        <div className={styles.decisionQ}>{req.question}</div>
        {!inFeed && req.context && (
          <div className={styles.decisionCtx}>{req.context}</div>
        )}

        {req.options && req.options.length > 0 && (
          <div className={styles.decisionOpts}>
            {req.options.map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={submitting}
                className={styles.decisionOptBtn}
                onClick={() => void submitAnswer(opt)}
              >
                <span>{opt}</span>
                <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                  选这个
                </span>
              </button>
            ))}
          </div>
        )}

        <div
          className={styles.decisionCustomRow}
          style={!inFeed ? { marginTop: "auto", paddingTop: 2 } : undefined}
        >
          <input
            type="text"
            className={styles.textInputInline}
            placeholder="或者写一句你的决定…"
            value={customAns}
            onChange={(e) => setCustomAns(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && customAns.trim()) {
                e.preventDefault();
                void submitAnswer(customAns);
              }
            }}
          />
          <button
            type="button"
            disabled={submitting || !customAns.trim()}
            className={`${styles.btnPrimary} ${styles.btnSm}`}
            onClick={() => void submitAnswer(customAns)}
          >
            确认
          </button>
        </div>

        {canSaveAsRule && (
          <label className={styles.checkLabel}>
            <input
              type="checkbox"
              checked={saveAsRule}
              onChange={(e) => setSaveAsRule(e.target.checked)}
            />
            <span>同时记为团队要求，以后自动按此执行</span>
          </label>
        )}
      </div>
      {!inFeed && (
        <div className={styles.boardCardFoot}>
          <span>关联任务：{req.task_title || "团队协作决策"}</span>
          {onOpenTask ? (
            <button
              type="button"
              className={styles.linkInlineBtn}
              onClick={() => onOpenTask(req.group_id)}
            >
              进入任务 ›
            </button>
          ) : (
            <span className={styles.boardCardEnter}>待你决定</span>
          )}
        </div>
      )}
    </div>
  );
}
