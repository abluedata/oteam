import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Drawer,
  Dropdown,
  Empty,
  Input,
  List,
  Space,
  Spin,
  Switch,
} from "antd";
import {
  GitFork,
  History,
  MessagesSquare,
  Settings2,
  Shield,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { readForkLineageMap } from "../../utils/forkLineage";
import {
  octopBotApi,
  type SideMessage,
  type WorkspaceBot,
} from "../../api/modules/octopBot";
import {
  octopThreadsApi,
  type OctopThread,
} from "../../api/modules/octopThreads";
import { useAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerMonthDayClock } from "../../utils/formatMessageTime";
import { isBotOnlyDesktop } from "../../utils/desktopBridge";
import { canAccessPath } from "../../utils/permissions";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
import { apiErrorMessage } from "../../utils/apiError";
import EditAgentDrawer from "../Experts/components/EditAgentDrawer";
import ChatPage from "../Chat";
import {
  ChatRouteContext,
  type EmbeddedMessageSlotMeta,
} from "../Chat/ChatRouteContext";
import styles from "./index.module.less";
import ReferenceDialog from "./ReferenceDialog";
import GroupMemory from "./GroupMemory";
import BotComputerSettings from "./BotComputerSettings";
import AppearanceModal from "./AppearancePicker";
import { BotCharacter, type BotMotion } from "./BotCharacter";
import RoomIdentity from "./RoomIdentity";
import BotDetailsPanel from "./BotDetailsPanel";
import directory from "./directory.module.less";

function formatHistoryTime(ts?: number, timeZone?: string): string {
  if (!ts || !Number.isFinite(ts)) return "";
  return formatServerMonthDayClock(ts, timeZone, { padded: true });
}

function ThreadHistory({
  agentId,
  activeThreadId,
  onClose,
}: {
  agentId: string;
  activeThreadId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timeZone = useServerTimezone();
  const [rows, setRows] = useState<OctopThread[]>([]);
  const [limit, setLimit] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setLoading(true);
    void octopThreadsApi
      .list(agentId, limit + 1)
      .then((result) => {
        if (current) setRows(result);
      })
      .catch((e) => {
        if (current) setError(apiErrorMessage(e, t("octopBot.failed"), t));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [agentId, limit, t]);

  const resolvedActiveId =
    activeThreadId || rows.find((r) => r.is_active)?.thread_id;
  const forkMap = readForkLineageMap();
  const activeForkRecord = resolvedActiveId ? forkMap[resolvedActiveId] : null;

  return (
    <Drawer open onClose={onClose} title={t("octopBot.history")}>
      {error && <Alert type="error" message={error} />}
      <List
        loading={loading}
        split={false}
        dataSource={rows.slice(0, limit)}
        renderItem={(row) => {
          const isCurrent = row.thread_id === resolvedActiveId;
          const isSourceParent =
            Boolean(activeForkRecord) &&
            activeForkRecord?.sourceThreadId === row.thread_id;
          const forkMeta = forkMap[row.thread_id];
          const timeStr = formatHistoryTime(
            row.last_active || row.created_at,
            timeZone,
          );

          return (
            <List.Item style={{ padding: "4px 0" }}>
              <button
                type="button"
                aria-current={isCurrent ? "true" : undefined}
                className={`${styles.historyCard} ${
                  isCurrent ? styles.historyCardActive : ""
                }`}
                onClick={() => {
                  navigate(
                    "/octop-bot/bots/" +
                      encodeURIComponent(agentId) +
                      "/" +
                      encodeURIComponent(row.thread_id),
                  );
                  onClose();
                }}
              >
                <div className={styles.historyCardTop}>
                  <span className={styles.historyCardTitle}>
                    {row.title || t("chatWelcome.newChat")}
                  </span>
                  {isCurrent && (
                    <span className={styles.historyBadgeCurrent}>当前会话</span>
                  )}
                  {isSourceParent && !isCurrent && (
                    <span className={styles.historyBadgeSource}>原对话</span>
                  )}
                  {forkMeta && (
                    <span className={styles.historyBadgeFork}>
                      <GitFork size={10} />
                      <span>分叉</span>
                    </span>
                  )}
                </div>
                <div className={styles.historyCardSub}>
                  {forkMeta ? (
                    <span>源自「{forkMeta.sourceTitle}」</span>
                  ) : (
                    <span>
                      {row.has_messages === false ? "空白会话" : "历史对话"}
                    </span>
                  )}
                  {timeStr && <span>{timeStr}</span>}
                </div>
              </button>
            </List.Item>
          );
        }}
      />
      {rows.length > limit && (
        <Button
          loading={loading}
          onClick={() => setLimit((value) => value + 30)}
        >
          {t("octopBot.more")}
        </Button>
      )}
    </Drawer>
  );
}

interface SideTurn {
  question: string;
  answer?: string;
  error?: string;
}
export default function BotChat({
  bot,
  roster,
  threadId,
  title,
  motion,
  onOpenList,
  inGroup,
  onChanged,
  extraHeaderControls,
  subHeaderBanner,
  renderMessageBadge,
  renderMessageActions,
  renderMessageFooter,
  onOpenNewTask,
}: {
  bot: WorkspaceBot;
  roster: WorkspaceBot[];
  threadId?: string;
  title: React.ReactNode;
  motion?: BotMotion;
  onOpenList?: () => void;
  inGroup: boolean;
  onChanged: () => void;
  extraHeaderControls?: React.ReactNode;
  subHeaderBanner?: React.ReactNode;
  renderMessageBadge?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  renderMessageActions?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  renderMessageFooter?: (msg: EmbeddedMessageSlotMeta) => React.ReactNode;
  onOpenNewTask?: () => void;
}) {
  const { t } = useTranslation();
  const { agents, refresh } = useAgent();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [details, setDetails] = useState(false);
  useEffect(() => setDetails(false), [bot.agent_id]);
  const [panel, setPanel] = useState<
    | "side"
    | "appearance"
    | "history"
    | "settings"
    | "reference"
    | "teamMemory"
    | "privacy"
    | null
  >(null);
  const [privacyError, setPrivacyError] = useState("");
  const [editingAppearance, setEditingAppearance] = useState(false);
  const [privacySaving, setPrivacySaving] = useState(false);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<SideTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const stamp = useRef(0);
  const snapshot = useRef<number>();
  const insertReference = useRef<(text: string) => void>();
  // Side answers remain scoped to the thread whose snapshot was used.
  useEffect(() => {
    const generation = ++stamp.current;
    setPanel(null);
    setEditingAppearance(false);
    setDraft("");
    setTurns([]);
    setBusy(false);
    snapshot.current = undefined;
    insertReference.current = undefined;
    return () => {
      stamp.current = generation + 1;
    };
  }, [bot.agent_id, threadId]);
  const ask = useCallback(
    async (question: string) => {
      if (!threadId || !question.trim() || busy) return;
      const text = question.trim(),
        generation = stamp.current;
      setBusy(true);
      setDraft("");
      setTurns((prev) => [...prev, { question: text }]);
      let completed: SideTurn;
      try {
        const previous: SideMessage[] = turns
          .filter((turn) => turn.answer)
          .slice(-6)
          .flatMap((turn) => [
            { role: "user" as const, text: turn.question },
            { role: "assistant" as const, text: turn.answer! },
          ]);
        const { answer, snapshot_seq } = await octopBotApi.side(
          bot.agent_id,
          threadId,
          text,
          snapshot.current,
          previous,
        );
        if (stamp.current === generation) snapshot.current = snapshot_seq;
        completed = { question: text, answer };
      } catch (e) {
        completed = {
          question: text,
          error: apiErrorMessage(e, t("octopBot.failed"), t),
        };
      }
      if (stamp.current === generation) {
        setTurns((prev) => [...prev.slice(0, -1), completed]);
        setBusy(false);
      }
    },
    [bot.agent_id, threadId, busy, t, turns],
  );
  const openSide = useCallback(
    (question: string) => {
      setPanel("side");
      if (question && threadId && !busy) void ask(question);
      else if (question) setDraft(question);
    },
    [ask, threadId, busy],
  );
  const openReference = useCallback((insert: (text: string) => void) => {
    insertReference.current = insert;
    setPanel("reference");
  }, []);
  const host = useMemo(
    () => ({
      basePath: "/octop-bot/bots",
      recipient: { id: bot.agent_id, name: bot.name },
      isChief: bot.is_main,
      openSide,
      openReference,
      renderMessageBadge,
      renderMessageActions,
      renderMessageFooter,
      onOpenNewTask,
      renderAvatar: (
        id: string | null | undefined,
        size: number,
        working: boolean,
      ) => {
        const sender = id ? roster.find((b) => b.agent_id === id) : bot;
        return sender ? (
          <BotCharacter
            bot={sender}
            size={size}
            state={
              working
                ? sender.agent_id === bot.agent_id &&
                  motion &&
                  motion !== "idle"
                  ? motion
                  : "working"
                : "idle"
            }
          />
        ) : null;
      },
    }),
    [
      openSide,
      openReference,
      renderMessageBadge,
      renderMessageActions,
      renderMessageFooter,
      onOpenNewTask,
      bot,
      roster,
      motion,
    ],
  );
  const standalone = isBotOnlyDesktop();
  const agent = agents.find((a) => a.agent_id === bot.agent_id);
  const capabilityLinks = [
    ["/personalization/memory", "nav.memory"],
    ["/workbench/browser", "chat.openBrowser"],
    ["/remote-desktop/desktop", "nav.remoteDesktop"],
    ["/personalization/channels", "nav.channels"],
    ["/connectors", "nav.connectors"],
    ["/skill-packages", "nav.skillPackages"],
    ["/acp", "nav.acp"],
    ["/tasks", "nav.tasks"],
    ["/token-usage", "nav.tokenUsage"],
  ].filter(([path]) => canAccessPath(user, path));
  return (
    <>
      <div
        className={standalone ? directory.chatLayout : directory.transparent}
      >
        <div className={standalone ? directory.column : directory.transparent}>
          {standalone ? (
            <RoomIdentity
              expanded={details}
              onToggle={() => setDetails((v) => !v)}
              onList={onOpenList}
            >
              {title}
            </RoomIdentity>
          ) : (
            <header className={styles.header}>
              {title}
              <Space size={2}>
                {extraHeaderControls}
                {!standalone &&
                  agent?.kind === "expert" &&
                  !agent.is_shared &&
                  canAccessPath(user, "/remote-desktop/desktop") && (
                    <BotComputerSettings
                      key={bot.agent_id}
                      botId={bot.agent_id}
                    />
                  )}
                <Button
                  type="text"
                  title={t("octopBot.history")}
                  aria-label={t("octopBot.history")}
                  icon={<History size={17} />}
                  onClick={() => setPanel("history")}
                />
                <Button
                  type="text"
                  title={t("octopBot.side")}
                  aria-label={t("octopBot.side")}
                  icon={<MessagesSquare size={17} />}
                  onClick={() => openSide("")}
                />
                <Dropdown
                  trigger={["click"]}
                  menu={{
                    items: [
                      { key: "appearance", label: t("octopBot.avatar.title") },
                      ...(!standalone
                        ? [
                            {
                              key: "edit",
                              label: t("octopBot.botSettings"),
                              disabled: !agent,
                            },
                            { key: "privacy", label: t("octopBot.privacy") },
                            { key: "team", label: t("octopBot.teamMemory") },
                            {
                              key: "capabilities",
                              label: t("octopBot.capabilities"),
                              children: capabilityLinks.map(
                                ([path, label]) => ({
                                  key: path,
                                  label: t(label),
                                }),
                              ),
                            },
                          ]
                        : []),
                    ],
                    onClick: ({ key }) => {
                      if (key === "edit") setPanel("settings");
                      else if (key === "appearance") setPanel("appearance");
                      else if (key === "privacy") {
                        setPrivacyError("");
                        setPanel("privacy");
                      } else if (key === "team") setPanel("teamMemory");
                      else
                        navigate(
                          key === "/workbench/browser"
                            ? key +
                                "?bot_id=" +
                                encodeURIComponent(bot.agent_id)
                            : key,
                        );
                    },
                  }}
                >
                  <Button
                    type="text"
                    title={t("octopBot.botSettings")}
                    aria-label={t("octopBot.botSettings")}
                    icon={<Settings2 size={17} />}
                  />
                </Dropdown>
              </Space>
            </header>
          )}
          {subHeaderBanner}
          <div className={styles.chat}>
            <ChatRouteContext.Provider value={host}>
              <ChatPage />
            </ChatRouteContext.Provider>
          </div>
        </div>
        {standalone && details && (
          <BotDetailsPanel
            key={bot.agent_id}
            bot={bot}
            motion={motion}
            onClose={() => setDetails(false)}
            onHistory={() => setPanel("history")}
            onSide={() => openSide("")}
            onAppearance={() => setPanel("appearance")}
            onEdit={() => setPanel("settings")}
            onMemory={() => setPanel("teamMemory")}
            onPrivacy={() => {
              setPrivacyError("");
              setPanel("privacy");
            }}
          />
        )}
      </div>
      {panel === "history" && (
        <ThreadHistory
          agentId={bot.agent_id}
          activeThreadId={threadId}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "appearance" && (
        <AppearanceModal
          bot={bot}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            onChanged();
          }}
        />
      )}
      {panel === "reference" && (
        <ReferenceDialog
          onClose={() => setPanel(null)}
          onPick={(value) => insertReference.current?.(value)}
        />
      )}
      {panel === "teamMemory" && <GroupMemory onClose={() => setPanel(null)} />}
      {panel === "privacy" && (
        <Drawer
          open
          title={t("octopBot.privacy")}
          onClose={() => setPanel(null)}
        >
          <Space>
            <Shield size={17} />
            <strong>{t("octopBot.privacy")}</strong>
            <Switch
              checked={bot.is_private}
              loading={privacySaving}
              disabled={
                !bot.is_private &&
                (!agent ||
                  agent.is_shared ||
                  agent.kind === "managed" ||
                  bot.is_main ||
                  inGroup)
              }
              onChange={async (value) => {
                setPrivacySaving(true);
                try {
                  await octopBotApi.privacy(bot.agent_id, value);
                  onChanged();
                  setPanel(null);
                } catch (e) {
                  setPrivacyError(apiErrorMessage(e, t("octopBot.failed"), t));
                } finally {
                  setPrivacySaving(false);
                }
              }}
            />
          </Space>
          <p>{t("octopBot.privacyHelp")}</p>
          {privacyError && <Alert type="error" message={privacyError} />}
        </Drawer>
      )}
      {panel === "settings" && (
        <EditAgentDrawer
          avatarEditor={
            <Button
              type="text"
              onClick={() => setEditingAppearance(true)}
              icon={<BotCharacter bot={bot} size={28} />}
            >
              {t("octopBot.avatar.title")}
            </Button>
          }
          open
          agent={agent ?? null}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            void refresh({ silent: true, force: true });
            onChanged();
          }}
        />
      )}
      {editingAppearance && panel === "settings" && (
        <AppearanceModal
          bot={bot}
          onClose={() => setEditingAppearance(false)}
          onSaved={() => {
            setEditingAppearance(false);
            onChanged();
          }}
        />
      )}
      {panel === "side" && (
        <Drawer
          open
          title={t("octopBot.side")}
          onClose={() => setPanel(null)}
          width={420}
          mask={false}
        >
          {!threadId && (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t("octopBot.sideNeedsThread")}
            />
          )}
          {turns.map((turn, index) => (
            <div key={index} className={styles.sideTurn}>
              <strong>{turn.question}</strong>
              {turn.error ? (
                <Alert type="error" message={turn.error} />
              ) : turn.answer ? (
                <LazyMarkdown content={turn.answer} />
              ) : (
                <Spin size="small" />
              )}
            </div>
          ))}
          {threadId && (
            <>
              <Input.TextArea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t("octopBot.sidePrompt")}
                autoSize={{ minRows: 3, maxRows: 8 }}
              />
              <Button
                className={styles.sideSend}
                type="primary"
                loading={busy}
                disabled={!draft.trim()}
                onClick={() => void ask(draft)}
              >
                {t("octopBot.send")}
              </Button>
            </>
          )}
        </Drawer>
      )}
    </>
  );
}
