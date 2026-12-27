import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "antd";
import {
  ChevronRight,
  Image as ImageIcon,
  ListChecks,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  X,
} from "lucide-react";
import {
  hasExpertThread,
  organizationMessagesApi,
  type LinkedTaskMessage,
  type PersonalStep,
} from "../../../api/modules/organizationMessages";
import { octopThreadsApi } from "../../../api/modules/octopThreads";
import {
  externalAgentLabels,
  isExternalAgentId,
} from "../../../api/modules/externalAgents";
import type { ChatAttachment } from "../hooks/useChat";
import ChatInput from "./ChatInput";
import { newId } from "../../../api/modules/remote/types";
import { useAgent } from "../../../context/AgentContext";
import { ProfileAvatar } from "../../Admin/Users/ProfileAvatar";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { formatMessageTime } from "../../../utils/formatMessageTime";
import { useChatNavigate } from "../ChatRouteContext";
import type { WorkspaceBot } from "../../../api/modules/octopBot/botWorkspace";
import {
  assignedSteps,
  type TaskConversation,
} from "../utils/taskConversations";
import { TaskMarkdown } from "./TaskMarkdown";
import { SharedAgentAvatar } from "./SharedAgentAvatar";
import type { OpenDetail } from "./ExpertConversationCard";
import {
  explainPersonalStepError,
  stepStatusTone,
} from "./personalStepHelpers";
import styles from "./HandoffConversation.module.less";

type Continue = Parameters<typeof organizationMessagesApi.continueTask>[0];
interface Props {
  expert: string;
  bots?: WorkspaceBot[];
  conversation: TaskConversation;
  expanded: boolean;
  onClose: () => void;
  onExpand: () => void;
  openDetail: OpenDetail;
  refreshLinks: () => Promise<void>;
  rememberLinkedTask: (item: LinkedTaskMessage) => void;
}

function textContent(blocks: unknown) {
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

// The assignment thread also contains the internal execution prompt. Only
// display the expert's actual reply, and use the linked original for the user.
function RoundAnswer({
  item,
  step,
  openDetail,
}: {
  item: LinkedTaskMessage;
  step?: PersonalStep;
  openDetail: OpenDetail;
}) {
  const { t } = useTranslation();
  const thread = step && hasExpertThread(step) ? step.session_id : undefined;
  const agent = step?.agent;
  const excerpt = item.strategy === "single" ? item.result_excerpt : undefined;
  const [answer, setAnswer] = useState("");
  const needsFull = !excerpt || excerpt.endsWith("…") || excerpt.length >= 600;
  const ready =
    step?.status === "completed" && step.executor_ack === "responded";
  useEffect(() => {
    if (!ready || !agent || !thread || !needsFull) return;
    let current = true;
    void octopThreadsApi
      .history(agent, thread, { limit: 10 })
      .then((history) => {
        if (!current || history.thread_id !== thread) return;
        const last = [...history.messages]
          .reverse()
          .find(
            (m) =>
              m.role === "assistant" && (!m.agent_id || m.agent_id === agent),
          );
        if (last) setAnswer(textContent(last.content));
      })
      .catch(() => {
        /* Retain the verified excerpt and detail link. */
      });
    return () => {
      current = false;
    };
  }, [ready, agent, thread, needsFull]);
  const result = answer || excerpt;
  const status =
    item.status === "running" ? step?.status ?? item.status : item.status;
  const failed = step?.error || status === "failed";
  return (
    <>
      {result && <TaskMarkdown>{result}</TaskMarkdown>}
      {failed ? (
        <span className={styles.error}>
          {explainPersonalStepError(step?.error, t)}
        </span>
      ) : item.question_text && !item.question_expired ? (
        <div>{item.question_text}</div>
      ) : (
        !result && (
          <span className={styles.progress} data-tone={stepStatusTone(status)}>
            {t("remote.status." + status, status)}
          </span>
        )
      )}
      {(failed || (needsFull && !answer && ready) || item.delivery_error) && (
        <button
          type="button"
          className={styles.detail}
          onClick={() => openDetail(item.group_id, step?.node)}
        >
          {t("chat.workspace.handoffProgress")}
        </button>
      )}
    </>
  );
}

function HandoffComposer({
  expert,
  conversation,
  rememberLinkedTask,
  refreshLinks,
}: Props) {
  const { t } = useTranslation();
  const { latest: item, root } = conversation;
  const step = assignedSteps(item).find((s) => s.agent === expert);
  const model = step?.model;
  const runner = step?.runner;
  const user = useCurrentUser();
  const name = step?.expert_name || item.selected_experts?.[0] || expert;
  const [error, setError] = useState("");
  const retry = useRef<Continue | null>(null);
  const busy = useRef(false);
  const question =
    item.status === "waiting" && !item.question_expired && item.question_id;
  const allowed =
    item.strategy === "single" &&
    !item.revoked &&
    !item.workspace_name &&
    !item.workspace_mounts?.length &&
    item.selected_expert_ids?.length === 1 &&
    item.selected_expert_ids[0] === expert &&
    (item.status === "completed" ||
      Boolean(question) ||
      (item.can_guide && ["running", "accepted"].includes(item.status)));
  const allowImages = Boolean(allowed && item.status === "completed");
  async function send(text: string, files: ChatAttachment[] = []) {
    const body = text.trim();
    if (!allowed || busy.current) return false;
    if (!body || body.length > 4000) {
      setError(t(body ? "handoffPane.tooLong" : "handoffPane.imageText"));
      return false;
    }
    const attachments = files.flatMap((file) =>
      file.kind === "image" &&
      file.workspacePath &&
      file.mediaType &&
      file.uploadId &&
      file.uploadTaskId === item.group_id
        ? [
            {
              workspace_path: file.workspacePath,
              media_type: file.mediaType,
              upload_id: file.uploadId,
            },
          ]
        : [],
    );
    if (
      files.length &&
      (!allowImages || attachments.length !== files.length || files.length > 4)
    ) {
      setError(
        t(
          !allowImages
            ? "handoffPane.imagesUnavailable"
            : "handoffPane.staleImage",
        ),
      );
      return false;
    }
    const previous = retry.current;
    const command: Continue =
      previous &&
      previous.text === body &&
      JSON.stringify(previous.attachments ?? []) ===
        JSON.stringify(attachments) &&
      previous.task_id === item.group_id &&
      previous.requirements_version === item.requirements_version &&
      previous.run_id === item.run_id &&
      previous.generation === item.generation
        ? previous
        : {
            source_id: item.source_id,
            task_id: item.group_id,
            expert_id: expert,
            run_id: item.run_id,
            generation: item.generation,
            requirements_version: item.requirements_version,
            command_id: newId(),
            text: body,
            ...(attachments.length ? { attachments } : {}),
            ...(question ? { question_id: question } : {}),
          };
    retry.current = command;
    busy.current = true;
    setError("");
    try {
      const accepted = await organizationMessagesApi.continueTask(command);
      if (
        accepted.source_id !== item.source_id ||
        accepted.agent_id !== item.agent_id ||
        !(
          accepted.group_id === item.group_id ||
          accepted.parent_task_id === item.group_id
        ) ||
        !accepted.selected_expert_ids?.includes(expert)
      )
        throw new Error("stale");
      rememberLinkedTask(accepted);
      retry.current = null;
      return true;
    } catch {
      setError(t("handoffPane.failed"));
      return false;
    } finally {
      busy.current = false;
      void refreshLinks();
    }
  }

  return (
    <footer className={styles.footer} data-handoff-input="">
      <ChatInput
        chiefChat
        managed
        botName={name}
        workspaceModel={{
          name: isExternalAgentId(runner)
            ? externalAgentLabels[runner]
            : model || t("handoffPane.engine"),
          model: isExternalAgentId(runner) ? model : undefined,
          effort: step?.effort,
          title: t("handoffPane.bound"),
        }}
        handoff={{
          source_id: item.source_id,
          task_id: item.group_id,
          allowImages,
          placeholder: !allowed
            ? t("handoffPane.readOnly")
            : question
            ? t("handoffPane.answer")
            : t("handoffPane.sendTo", { name }),
        }}
        agentId={expert}
        threadId={JSON.stringify([
          "handoff",
          user?.id,
          item.source_id,
          root.group_id,
        ])}
        isStreaming={false}
        disabled={!allowed}
        leading={
          error ? (
            <div role="alert" className={styles.error}>
              {error}
            </div>
          ) : null
        }
        onCancel={() => {}}
        onSend={send}
      />
    </footer>
  );
}

export function HandoffConversation(props: Props) {
  const { expert, conversation, expanded, onClose, onExpand, openDetail } =
    props;
  const { root, rounds, latest } = conversation;
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  const user = useCurrentUser();
  const me = user?.display_name || user?.username || t("handoffPane.me");
  const zone = useServerTimezone();
  const { agents } = useAgent();
  const actor = agents.find((a) => a.agent_id === expert);
  const profile = props.bots?.find((bot) => bot.agent_id === expert);
  const step = assignedSteps(latest).find((s) => s.agent === expert);
  const name =
    step?.expert_name || actor?.name || latest.selected_experts?.[0] || expert;
  const title = root.title || root.request_text;
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const follow = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === "undefined" || !el.firstElementChild) return;
    const observer = new ResizeObserver(follow);
    observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [latest.group_id, latest.requirements_version, latest.status]);
  const expand = t(expanded ? "handoffPane.restore" : "handoffPane.expand");
  const detail = () => openDetail(latest.group_id, step?.node);
  const session = step && hasExpertThread(step) ? step.session_id : undefined;
  return (
    <>
      <header className={styles.header}>
        <div className={styles.heading}>
          <strong title={title}>{title}</strong>
          <div>
            <span>{t("handoffPane.chief")}</span>
            <ChevronRight size={12} />
            <span>{name}</span>
          </div>
        </div>
        <button
          type="button"
          title={t("chat.workspace.handoffProgress")}
          aria-label={t("chat.workspace.handoffProgress")}
          onClick={detail}
        >
          <ListChecks size={17} />
        </button>
        {session && (
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                {
                  key: "full",
                  label: t("handoffPane.openExpert"),
                  onClick: () =>
                    navigate(
                      "/chat/" +
                        encodeURIComponent(expert) +
                        "/" +
                        encodeURIComponent(session),
                    ),
                },
                {
                  key: "progress",
                  label: t("chat.workspace.handoffProgress"),
                  onClick: detail,
                },
              ],
            }}
          >
            <button type="button" aria-label={t("handoffPane.more")}>
              <MoreHorizontal size={16} />
            </button>
          </Dropdown>
        )}
        <button
          type="button"
          aria-label={expand}
          title={expand}
          onClick={onExpand}
        >
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        <button
          type="button"
          aria-label={t("handoffPane.close")}
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </header>
      <div
        className={styles.history}
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        }}
      >
        <div>
          {rounds.map((item) => {
            const current = assignedSteps(item).find((s) => s.agent === expert);
            const assignment = current?.assignment?.trim();
            const request = item.request_text?.trim() || item.title;
            const updates = item.guidance_history?.length
              ? item.guidance_history
              : item.guidance
              ? [item.guidance]
              : [];
            return (
              <section key={item.group_id}>
                <article className={styles.message + " " + styles.own}>
                  <ProfileAvatar
                    url={user?.avatar_url}
                    icon={user?.avatar_icon}
                    kind="user"
                    className={styles.userAvatar}
                  />
                  <div className={styles.content}>
                    <div className={styles.meta}>
                      {me}{" "}
                      <time>
                        {formatMessageTime(item.created_at * 1000, zone)}
                      </time>
                    </div>
                    {[request, ...updates].map((line, index) => (
                      <div key={index} className={styles.userBubble}>
                        {index === 0 && !!item.image_count && (
                          <small className={styles.attached}>
                            <ImageIcon size={13} aria-hidden />
                            {t("handoffPane.images", {
                              total: item.image_count,
                            })}
                          </small>
                        )}
                        {line}
                      </div>
                    ))}
                  </div>
                </article>
                <article className={styles.message}>
                  <SharedAgentAvatar
                    bot={profile}
                    iconName={actor?.icon_name}
                    iconUrl={actor?.icon_url}
                    color={actor?.color}
                    size={32}
                    iconSize={22}
                    motion={item.status === "running" ? "working" : "idle"}
                  />
                  <div className={styles.content}>
                    <div className={styles.meta}>
                      {current?.expert_name || name}
                    </div>
                    <div className={styles.reply}>
                      {assignment && assignment !== request && (
                        <blockquote>{assignment}</blockquote>
                      )}
                      <RoundAnswer
                        key={JSON.stringify([
                          current?.session_id,
                          item.run_id,
                          item.requirements_version,
                        ])}
                        item={item}
                        step={current}
                        openDetail={openDetail}
                      />
                    </div>
                  </div>
                </article>
              </section>
            );
          })}
        </div>
      </div>
      <HandoffComposer {...props} />
    </>
  );
}
