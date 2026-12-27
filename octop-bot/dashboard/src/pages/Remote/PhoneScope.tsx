import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import {
  sameScope,
  type Scope,
  type Target,
} from "../../api/modules/remote/types";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import {
  formatServerDateTime,
  formatServerIsoDateTime,
} from "../../utils/formatMessageTime";
import styles from "./Remote.module.less";

function scopeTime(item: Target, timezone: string) {
  const stamp = item.updated_at;
  return typeof stamp === "number"
    ? formatServerDateTime(stamp, timezone)
    : stamp && formatServerIsoDateTime(stamp, timezone);
}

function suffix(item: Target, targets: Target[]) {
  return targets.some(
    (other) =>
      !sameScope(item, other) &&
      item.title === other.title &&
      item.target_type === other.target_type,
  )
    ? " · #" + item.target_id.slice(-8)
    : "";
}

export function PhoneSelection({
  scopes,
  targets,
}: {
  scopes: Scope[];
  targets: Target[];
}) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  return (
    <div className={styles.scopeSummary}>
      {scopes.map((scope) => {
        const item = targets.find((entry) => sameScope(scope, entry));
        return (
          <span key={JSON.stringify([scope.target_type, scope.target_id])}>
            {item ? (
              <>
                <span>{item.title}</span>
                <small>
                  {[
                    t("remote.kind." + item.target_type),
                    scopeTime(item, timezone),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  {suffix(item, targets)}
                </small>
              </>
            ) : (
              <small>{t("remote.unavailable")}</small>
            )}
          </span>
        );
      })}
    </div>
  );
}

export function PhoneScope({
  allowed,
  checked,
  onChange,
  busy,
}: {
  allowed: Target[];
  checked: Target[];
  onChange: (items: Target[]) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const matches = allowed.filter(
    (item) =>
      item.title.toLocaleLowerCase().includes(query) ||
      item.target_id.toLocaleLowerCase().endsWith(query.replace(/^#/, "")),
  );
  // Always show the complete grant, even when the search hides a checked item.
  const rows = query
    ? [...checked, ...matches.filter((item) => !checked.includes(item))]
    : allowed;
  return (
    <>
      <p>{t("remote.choose")}</p>
      <label className={styles.phoneSearch}>
        <Search size={16} />
        <input
          type="search"
          value={search}
          aria-label={t("remote.findScope")}
          placeholder={t("remote.findScope")}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <div className={styles.selection}>
        <small aria-live="polite">
          {t("remote.chosenCount", { n: checked.length })}
        </small>
        {checked.length > 0 && (
          <button type="button" disabled={busy} onClick={() => onChange([])}>
            {t("remote.clearSelection")}
          </button>
        )}
      </div>
      <div className={styles.scope}>
        {rows.map((item) => {
          const active = checked.includes(item);
          const time = scopeTime(item, timezone);
          return (
            <label
              key={JSON.stringify([item.target_type, item.target_id])}
              data-selected={active}
            >
              <input
                type="checkbox"
                checked={active}
                disabled={busy || (!active && checked.length >= 64)}
                onChange={() =>
                  onChange(
                    active
                      ? checked.filter((entry) => entry !== item)
                      : [...checked, item],
                  )
                }
              />
              <span className={styles.scopeItem}>
                <span>{item.title}</span>
                <small>
                  {t("remote.kind." + item.target_type)} ·{" "}
                  {t("remote.status." + item.status, {
                    defaultValue: item.status,
                  })}
                  {item.capabilities.every((action) => action === "pair") && (
                    <>
                      {" "}
                      · <span>{t("remote.viewOnly")}</span>
                    </>
                  )}
                  {time && <> · {time}</>}
                  {suffix(item, allowed)}
                </small>
              </span>
            </label>
          );
        })}
        {!matches.length && <small>{t("remote.noMatchingTasks")}</small>}
      </div>
    </>
  );
}
