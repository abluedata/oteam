import { useEffect, useState } from "react";
import { App, Button, Spin, Tag } from "antd";
import { Copy, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import {
  acpApi,
  type AcpConnectResult,
  type AcpDetectedAgent,
} from "../../../../api/modules/acp";
import {
  managedAgentsApi,
  managedWorkspaceDir,
} from "../../../../api/modules/managedAgents";
import type { ACPRunnerConfig } from "../../../../api/types/acp";
import { useAgent } from "../../../../context/AgentContext";
import { apiErrorMessage } from "../../../../utils/apiError";
import { copyText } from "../../../../utils/copyText";
import { newWorkspaceAgentId } from "../../../Experts/components/agentBackendForm";
import { runnerIcon, runnerIconIsDark, runnerLabelKey } from "../constants";
import styles from "../index.module.less";

interface Props {
  runners: Record<string, ACPRunnerConfig>;
  disabled: boolean;
  onRunnersChange: (runners: Record<string, ACPRunnerConfig>) => void;
}

export function LocalAgentsPanel({
  runners,
  disabled,
  onRunnersChange,
}: Props) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const { agents, error: agentsError, refresh } = useAgent();
  const [scan, setScan] = useState(0);
  const [found, setFound] = useState<AcpDetectedAgent[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const [results, setResults] = useState<Record<string, AcpConnectResult>>({});

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setFound(null);
    setResults({});
    acpApi.detect().then(
      ({ agents }) => {
        if (!cancelled) setFound(agents);
      },
      (err) => {
        if (!cancelled) setError(err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [scan]);

  const expertFor = (runner: string) =>
    agents.find(
      (agent) =>
        agent.kind === "managed" &&
        !agent.bridge &&
        agent.is_owner === true &&
        agent.config?.managed_runner === runner,
    );

  const createExperts = async (missing: string[]) => {
    const { home } = await managedAgentsApi.template();
    const taken = new Set(agents.map((agent) => agent.name));
    for (const runner of missing) {
      const label = t(runnerLabelKey(runner));
      let name = label;
      for (let n = 2; taken.has(name); n++) name = `${label} ${n}`;
      const id = newWorkspaceAgentId();
      try {
        await managedAgentsApi.create({
          name,
          runner,
          agent_id: id,
          workspace_dir: managedWorkspaceDir(home, id),
          visibility: "owner",
          permission_mode: "ask",
        });
        taken.add(name);
      } catch (err) {
        const reason = apiErrorMessage(err, "", t);
        message.error(`${t("acp.local.botFailed", { name })} ${reason}`);
      }
    }
    await refresh({ silent: true, force: true });
  };

  const connect = async (keys: string[]) => {
    setBusy(keys);
    try {
      const { results } = await acpApi.connect(keys);
      setResults((prev) => ({
        ...prev,
        ...Object.fromEntries(results.map((item) => [item.runner, item])),
      }));
      const connected = results.filter((item) => item.status === "connected");
      if (!connected.length) return;
      onRunnersChange((await acpApi.getGlobalRunners()).runners);
      const missing = connected
        .map(({ runner }) => runner)
        .filter((runner) => !expertFor(runner));
      if (missing.length) await createExperts(missing);
    } catch (err) {
      message.error(apiErrorMessage(err, t("acp.local.failed"), t));
    } finally {
      setBusy([]);
    }
  };

  const enabled = ({ runner, enabled }: AcpDetectedAgent) =>
    runners[runner]?.enabled ?? enabled;
  const pending = (found ?? [])
    .filter((agent) => !enabled(agent) || !expertFor(agent.runner))
    .map(({ runner }) => runner);
  const blocked = disabled || !!agentsError || busy.length > 0;
  const scanning = !error && found === null;

  const renderRow = (agent: AcpDetectedAgent) => {
    const { runner } = agent;
    const label = t(runnerLabelKey(runner));
    const expert = expertFor(runner);
    const result = results[runner];
    const login = result?.status === "needs_login";
    const failed = result?.status === "failed";
    const connecting = busy.includes(runner);
    const canChat = enabled(agent) && expert && !login && !failed;
    const action = t(
      login || failed
        ? "acp.local.retry"
        : canChat
        ? "acp.local.check"
        : "acp.local.connect",
    );
    const state = connecting
      ? "acp.local.connecting"
      : login
      ? "acp.local.needsLogin"
      : failed
      ? "acp.local.failed"
      : enabled(agent)
      ? result
        ? "acp.local.connected"
        : "common.enabled"
      : "acp.local.notConnected";
    const command = login && result.login_command;
    return (
      <li key={runner} className={styles.localAgent}>
        <img
          src={runnerIcon(runner)}
          alt=""
          className={runnerIconIsDark(runner) ? styles.invertOnDark : undefined}
        />
        <div className={styles.localInfo}>
          <div className={styles.hostActions}>
            <strong>{label}</strong>
            <Tag
              color={
                login
                  ? "warning"
                  : failed
                  ? "error"
                  : enabled(agent)
                  ? "success"
                  : "default"
              }
            >
              {t(state)}
            </Tag>
          </div>
          <div className={styles.hostDetail}>
            {login
              ? command
                ? t("acp.local.loginHint", { command })
                : t("acp.local.loginNoCommand")
              : failed && result.detail
              ? t(`acp.host.reason.${result.detail}`, {
                  defaultValue: t("acp.host.reason.session_failed"),
                })
              : agent.path}
          </div>
        </div>
        <div className={styles.hostActions}>
          {command && (
            <Button
              size="small"
              type="text"
              icon={<Copy size={14} />}
              aria-label={t("acp.local.copyLogin")}
              title={t("acp.local.copyLogin")}
              onClick={async () => {
                if (await copyText(command))
                  message.success(t("common.copied"));
                else message.error(t("common.copyFailed"));
              }}
            />
          )}
          <Button
            size="small"
            aria-label={`${action} ${label}`}
            loading={connecting}
            disabled={blocked}
            onClick={() => void connect([runner])}
          >
            {action}
          </Button>
          {canChat && (
            <Button
              size="small"
              aria-label={`${t("acp.local.chat")} ${expert.name}`}
              disabled={blocked}
              onClick={() =>
                navigate(`/chat/${encodeURIComponent(expert.agent_id)}`)
              }
            >
              {t("acp.local.chat")}
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <section className={styles.localAgents} aria-label={t("acp.local.title")}>
      <div className={styles.hostActions}>
        <h3>{t("acp.local.title")}</h3>
        <Button
          size="small"
          icon={<RefreshCw size={14} />}
          loading={scanning}
          disabled={busy.length > 0}
          onClick={() => {
            if (agentsError) void refresh({ silent: true, force: true });
            setScan((n) => n + 1);
          }}
        >
          {t("acp.local.rescan")}
        </Button>
        {pending.length > 1 && (
          <Button
            size="small"
            type="primary"
            disabled={blocked}
            onClick={() => void connect(pending)}
          >
            {t("acp.local.connectAll", { count: pending.length })}
          </Button>
        )}
      </div>
      <p className={styles.scopeHint}>
        {t("acp.local.hint")} {t("acp.local.download")}
      </p>
      {error || agentsError ? (
        <div role="alert">
          {apiErrorMessage(error || agentsError, t("acp.local.scanFailed"), t)}
        </div>
      ) : found === null ? (
        <div role="status">
          <Spin size="small" /> {t("acp.local.scanning")}
        </div>
      ) : found.length === 0 ? (
        <div>{t("acp.local.none")}</div>
      ) : (
        <ul>{found.map(renderRow)}</ul>
      )}
    </section>
  );
}
