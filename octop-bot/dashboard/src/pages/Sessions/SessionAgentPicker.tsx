import { useRef, useState, type RefObject } from "react";
import { Button, Input, Popover } from "antd";
import { Check, ChevronDown, RefreshCw, Search, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  LocalSessionEngineInfo as Engine,
  LocalSessionProvider as Provider,
} from "../../api/modules/localSessions";
import { isExternalAgentId } from "../../api/modules/externalAgents";
import { executionEngineApi } from "../../api/modules/executionEngine";
import { ModelIcon } from "../../components/ModelIcon";
import { message } from "../../utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import { canStart, modelOptions } from "./sessionAgentPreferences";
import { AgentModelLabel, SessionAgentSettings } from "./SessionAgentSettings";
import styles from "./SessionAgentPicker.module.less";

interface Props {
  composer: RefObject<HTMLDivElement>;
  engines: Engine[];
  visible: Engine[];
  locked: boolean;
  inSession?: boolean;
  sessionProvider?: Provider;
  provider: Provider;
  label: string;
  model: string;
  onProvider: (provider: Provider) => void;
  onModel: (model: string) => void;
  onRefresh?: () => Promise<boolean>;
}

export function SessionAgentPicker({
  composer,
  engines,
  visible,
  locked,
  inSession = false,
  sessionProvider,
  provider,
  label,
  model,
  onProvider,
  onModel,
  onRefresh,
}: Props) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState({ gap: 8, height: 0 });
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ id: Provider; text: string }>();
  const engine = engines.find((e) => e.provider === provider);
  const choices = open ? modelOptions(engine) : [];
  if (open && model && !choices.includes(model)) choices.unshift(model);
  const matches = choices.filter((item) =>
    item.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const changeOpen = (next: boolean) => {
    // Anchor above the whole draft, including multiline and pasted images.
    if (next && composer.current && trigger.current) {
      const top = composer.current.getBoundingClientRect().top;
      setPosition({
        gap: Math.max(0, trigger.current.getBoundingClientRect().top - top) + 8,
        height: Math.max(128, top - 24),
      });
    }
    setOpen(next);
    setQuery("");
  };
  const refresh = async () => {
    if (!onRefresh || loading) return;
    setLoading(true);
    setStatus(undefined);
    try {
      if (engine?.available && isExternalAgentId(provider)) {
        const result = await executionEngineApi.probe(provider);
        setStatus({
          id: provider,
          text: [result.version, result.summary].filter(Boolean).join(" · "),
        });
      }
      if (!(await onRefresh()))
        message.error(t("workspaceSessions.loadFailed"));
    } catch (error) {
      message.error(
        apiErrorMessage(error, t("workspaceSessions.loadFailed"), t),
      );
    } finally {
      setLoading(false);
    }
  };
  const title = t("workspaceSessions.agentPicker");
  return (
    <>
      <Popover
        trigger="click"
        placement="topLeft"
        align={{ offset: [0, -position.gap], overflow: { shiftX: 8 } }}
        transitionName=""
        arrow={false}
        open={open}
        onOpenChange={changeOpen}
        styles={{
          body: {
            padding: 0,
            maxHeight: position.height || undefined,
            overflowY: "auto",
            overflowX: "hidden",
            borderRadius: 14,
          },
        }}
        destroyOnHidden
        content={
          <div className={styles.panel} role="dialog" aria-label={title}>
            {!locked && (
              <div className={styles.agents}>
                <div className={styles.heading}>
                  {t("workspaceSessions.createEngineLabel")}
                </div>
                {visible.map((item) => (
                  <button
                    type="button"
                    key={item.provider}
                    data-testid={"pick-" + item.provider}
                    disabled={!canStart(item)}
                    aria-pressed={item.provider === provider}
                    onClick={() => {
                      if (item.provider !== provider) onProvider(item.provider);
                      setQuery("");
                    }}
                  >
                    <ModelIcon model={item.provider} />
                    <span>{item.label}</span>
                    <small>
                      {!canStart(item)
                        ? t(
                            item.available
                              ? "workspaceSessions.engineCannotCreate"
                              : "workspaceSessions.engineUnavailable",
                          )
                        : item.provider === "oteam"
                        ? t("workspaceSessions.workspaceSource")
                        : t("workspaceSessions.localSource")}
                    </small>
                  </button>
                ))}
                {inSession &&
                  sessionProvider &&
                  provider !== sessionProvider && (
                    <div
                      className={styles.hint}
                      data-testid="agent-handoff-hint"
                    >
                      {t("workspaceSessions.agentHandoffHint")}
                    </div>
                  )}
              </div>
            )}
            <div className={styles.models}>
              {locked && (
                <div className={styles.locked}>
                  <ModelIcon model={provider} />
                  {label}
                  <small>
                    {t(
                      inSession
                        ? "workspaceSessions.agentBusy"
                        : "workspaceSessions.agentFixed",
                    )}
                  </small>
                </div>
              )}
              <div className={styles.search}>
                <Input
                  type="search"
                  autoFocus={!window.matchMedia?.("(pointer: coarse)").matches}
                  allowClear
                  prefix={<Search size={14} />}
                  value={query}
                  placeholder={t("workspaceSessions.searchModels")}
                  aria-label={t("workspaceSessions.searchModels")}
                  onChange={(e) => setQuery(e.target.value)}
                  onPressEnter={(e) => {
                    if (!e.nativeEvent.isComposing && matches.length === 1) {
                      onModel(matches[0]);
                      changeOpen(false);
                    }
                  }}
                />
              </div>
              <div className={styles.list}>
                {!query.trim() && (
                  <button
                    type="button"
                    aria-pressed={!model}
                    onClick={() => {
                      onModel("");
                      changeOpen(false);
                    }}
                  >
                    {t("workspaceSessions.modelDefault")}
                    {!model && <Check size={14} />}
                  </button>
                )}
                {matches.map((value) => (
                  <button
                    type="button"
                    key={value}
                    title={value}
                    aria-pressed={model === value}
                    onClick={() => {
                      onModel(value);
                      changeOpen(false);
                    }}
                  >
                    <AgentModelLabel model={value} />
                    {model === value && <Check size={14} />}
                  </button>
                ))}
                {!matches.length && (
                  <div className={styles.hint}>
                    {t(
                      query.trim()
                        ? "workspaceSessions.noMatch"
                        : "workspaceSessions.noCatalog",
                    )}
                  </div>
                )}
              </div>
              {status?.id === provider && status.text && (
                <div className={styles.hint} role="status">
                  {status.text}
                </div>
              )}
            </div>
            <div className={styles.footer}>
              <Button
                size="small"
                type="text"
                icon={<Settings2 size={14} />}
                data-testid="session-agent-settings"
                onClick={() => {
                  changeOpen(false);
                  setSettings(true);
                }}
              >
                {t("workspaceSessions.agentSettings")}
              </Button>
              {onRefresh && (
                <Button
                  size="small"
                  type="text"
                  icon={<RefreshCw size={13} />}
                  loading={loading}
                  onClick={refresh}
                >
                  {t("workspaceSessions.refreshModels")}
                </Button>
              )}
            </div>
          </div>
        }
      >
        <button
          type="button"
          ref={trigger}
          className={styles.trigger}
          data-testid="session-agent-picker"
          aria-expanded={open}
          aria-haspopup="dialog"
          title={locked && inSession ? t("workspaceSessions.agentBusy") : title}
        >
          <span
            data-testid={
              inSession || locked ? "composer-provider-identity" : undefined
            }
            className={styles.identity}
          >
            <ModelIcon model={provider} />
            <span>{label}</span>
          </span>
          {model && <ModelIcon model={model} beside={provider} size={15} />}
          <span className={styles.current}>
            {model || t("workspaceSessions.modelDefault")}
          </span>
          <ChevronDown size={13} />
        </button>
      </Popover>
      {settings && (
        <SessionAgentSettings
          engines={engines}
          onRefresh={onRefresh}
          onClose={() => setSettings(false)}
        />
      )}
    </>
  );
}
