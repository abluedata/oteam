import { useId, useEffect, useRef, useState, type ReactNode } from "react";
import { Spin } from "antd";
import { Check, ChevronRight, Monitor, RefreshCw, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ModelIcon } from "./ModelIcon";
import { message } from "../utils/antdMessage";
import { apiErrorMessage } from "../utils/apiError";
import styles from "./ModelPickerPanel.module.less";

export const modelPopoverProps = {
  trigger: "click",
  placement: "topLeft",
  align: { overflow: { shiftX: 8 } },
  arrow: false,
  destroyOnHidden: true,
  styles: { body: { padding: 0, overflow: "hidden", borderRadius: 14 } },
} as const;

interface Source {
  id: string;
  label: string;
  detail?: string;
  disabled?: boolean;
  select: () => void;
}

interface Model {
  id: string;
  name: string;
  icon?: ReactNode;
  actions?: ReactNode;
  hint?: string;
}

interface Props {
  heading?: string;
  compact?: boolean;
  sources?: Source[];
  source?: string;
  title: string;
  description: string;
  manage?: { label: string; open: () => void; testId?: string };
  models: Model[];
  selected?: string;
  onSelect: (id: string) => void;
  disabled?: boolean;
  onRefresh?: () => Promise<void>;
  onClose: () => void;
  empty?: string;
  children?: ReactNode;
}

export function ModelPickerPanel({
  heading,
  compact,
  sources,
  source,
  title,
  description,
  manage,
  models,
  selected,
  onSelect,
  disabled,
  onRefresh,
  onClose,
  empty,
  children,
}: Props) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const activeSource = useRef<HTMLButtonElement>(null);
  const activeModel = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const filter = query.trim().toLowerCase();
  const matches = filter
    ? models.filter(({ id, name, hint }) =>
        [id, name, hint].some((text) => text?.toLowerCase().includes(filter)),
      )
    : models;
  // The popover mounts its portal before it has a visible layout.
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const frame = requestAnimationFrame(
      () => searchInput.current?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      activeSource.current?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
      if (!filter) activeModel.current?.scrollIntoView?.({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [selected, source, filter, models.length]);

  const refresh = async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (error) {
      message.error(
        apiErrorMessage(error, t("workspaceSessions.loadFailed"), t),
      );
    } finally {
      setRefreshing(false);
    }
  };
  const card = (
    <>
      <Monitor size={14} aria-hidden />
      <span id={descriptionId}>
        <strong title={title}>{title}</strong>
        <small>{description}</small>
      </span>
      {manage && <ChevronRight size={13} aria-hidden />}
    </>
  );
  const search = t("chat.modelPickerSearch", "Search models");
  return (
    <div
      className={styles.panel}
      data-compact={compact || undefined}
      role="dialog"
      aria-label={t(
        sources?.length && !heading
          ? "workspaceSessions.agentPicker"
          : "chat.selectModel",
      )}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {!!sources?.length && (
        <div className={styles.sources}>
          <div className={styles.heading}>
            {heading ?? t("workspaceSessions.createEngineLabel")}
          </div>
          {sources.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              ref={item.id === source ? activeSource : undefined}
              aria-pressed={item.id === source}
              disabled={item.disabled}
              data-testid={"pick-" + item.id}
              title={item.label}
              onClick={() => {
                setQuery("");
                item.select();
              }}
            >
              <ModelIcon model={item.id || "oteam"} size={14} />
              <span>{item.label}</span>
              {item.detail && <small>{item.detail}</small>}
            </button>
          ))}
        </div>
      )}
      <div className={styles.catalog}>
        {manage ? (
          <button
            className={styles.card}
            type="button"
            aria-label={manage.label}
            aria-describedby={descriptionId}
            title={manage.label}
            data-testid={manage.testId}
            onClick={manage.open}
          >
            {card}
          </button>
        ) : (
          <div className={styles.card}>{card}</div>
        )}
        <label className={styles.search}>
          <Search size={13} aria-hidden />
          <input
            type="search"
            ref={searchInput}
            value={query}
            placeholder={search}
            aria-label={search}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing)
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!disabled && filter && matches.length === 1)
                onSelect(matches[0].id);
            }}
          />
        </label>
        <div
          className={styles.list}
          key={source}
          style={{
            height: `calc(var(--row-height) * ${Math.min(models.length, 8)})`,
          }}
        >
          {matches.map(({ id, name, icon, actions, hint }) => (
            <div className={styles.row} key={id}>
              <button
                type="button"
                title={hint || id || name}
                disabled={disabled}
                ref={selected === id ? activeModel : undefined}
                aria-pressed={selected === id}
                onClick={() => onSelect(id)}
              >
                {icon ?? (
                  <ModelIcon
                    model={
                      source === "antigravity" && /^orchestrator\b/i.test(name)
                        ? "gemini"
                        : id
                    }
                    size={14}
                  />
                )}
                <span>{name || id}</span>
                {selected === id && <Check size={13} aria-hidden />}
              </button>
              {actions}
            </div>
          ))}
          {!matches.length && (
            <div role="status" className={styles.hint}>
              {filter
                ? t("workspaceSessions.noMatch")
                : empty ?? t("handoffPane.noChoice")}
            </div>
          )}
        </div>
        {children && <div className={styles.options}>{children}</div>}
        {onRefresh && (
          <button
            type="button"
            className={styles.refresh}
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={refresh}
          >
            {refreshing ? (
              <Spin size="small" />
            ) : (
              <RefreshCw size={12} aria-hidden />
            )}
            {t("workspaceSessions.refreshModels")}
          </button>
        )}
      </div>
    </div>
  );
}
