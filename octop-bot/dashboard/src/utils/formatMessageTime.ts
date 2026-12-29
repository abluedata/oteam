/** Epoch-ms helpers shared by chat and memory history views. */

export function resolveMessageTimestampMs(raw: unknown): number {
  if (typeof raw === "number" && raw > 0) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 0;
}

function asDate(input: Date | string | number): Date | null {
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** YYYY-MM-DD in the given timezone (en-CA). */
export function formatServerYmd(
  input: Date | string | number,
  timeZone?: string,
): string {
  const d = asDate(input);
  if (!d) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function timeZoneOptions(
  timeZone?: string,
): Pick<Intl.DateTimeFormatOptions, "timeZone"> {
  return timeZone ? { timeZone } : {};
}

/** HH:mm (24h) in the given timezone. */
export function formatServerHourMinute(
  input: Date | string | number,
  timeZone?: string,
): string {
  const d = asDate(input);
  if (!d) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

/** HH:mm or HH:mm:ss (24h) in the server timezone; accepts epoch seconds or Date. */
export function formatServerClock(
  input: Date | number,
  timeZone?: string,
  withSeconds = false,
): string {
  const d =
    input instanceof Date
      ? input
      : new Date(input > 1e12 ? input : input * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
    hour12: false,
  }).formatToParts(d);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  if (!withSeconds) return `${hour}:${minute}`;
  const second = parts.find((p) => p.type === "second")?.value ?? "00";
  return `${hour}:${minute}:${second}`;
}

/** M/D or MM/DD + HH:mm in the server timezone; accepts epoch seconds or ms. */
export function formatServerMonthDay(
  input: Date | number,
  timeZone?: string,
  padded = false,
): string {
  const d =
    input instanceof Date
      ? input
      : new Date(input > 1e12 ? input : input * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: padded ? "2-digit" : "numeric",
    day: padded ? "2-digit" : "numeric",
  }).formatToParts(d);
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${month}/${day}`;
}

export function formatServerMonthDayClock(
  input: Date | number,
  timeZone?: string,
  opts?: { padded?: boolean; withSeconds?: boolean },
): string {
  const md = formatServerMonthDay(input, timeZone, Boolean(opts?.padded));
  const hm = formatServerClock(input, timeZone, Boolean(opts?.withSeconds));
  return md && hm ? `${md} ${hm}` : "";
}

/**
 * Calendar days between *then* and *now* in the given timezone
 * (today − then), floored. Positive when *then* is in the past.
 */
export function calendarDaysAgo(
  thenInput: Date | string | number,
  timeZone?: string,
  now: Date = new Date(),
): number {
  const then = asDate(thenInput);
  if (!then) return Number.NaN;
  const todayKey = formatServerYmd(now, timeZone);
  const thenKey = formatServerYmd(then, timeZone);
  const [ty, tm, td] = todayKey.split("-").map(Number);
  const [oy, om, od] = thenKey.split("-").map(Number);
  return Math.floor(
    (Date.UTC(ty, tm - 1, td) - Date.UTC(oy, om - 1, od)) / 86_400_000,
  );
}

/**
 * Format a chat date divider pill label ("Today", "Yesterday", or YYYY-MM-DD)
 * in the server timezone. Returns null for unset/synthetic timestamps (< 1 day).
 */
export function formatChatDateDivider(
  tsMs: number,
  timeZone: string | undefined,
  labels: { today: string; yesterday: string },
): string | null {
  if (!Number.isFinite(tsMs) || tsMs <= 86_400_000) return null;
  const ymd = formatServerYmd(tsMs, timeZone);
  if (!ymd) return null;
  const days = calendarDaysAgo(tsMs, timeZone);
  if (days === 0) return labels.today;
  if (days === 1) return labels.yesterday;
  return ymd;
}

export function formatMessageTime(tsMs: number, timeZone?: string): string {
  if (!tsMs || tsMs <= 0) return "";
  const d = new Date(tsMs);
  const now = new Date();
  const tz = timeZoneOptions(timeZone);
  const hhmm = d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    ...tz,
  });
  if (formatServerYmd(d, timeZone) === formatServerYmd(now, timeZone)) {
    return hhmm;
  }
  const date = d.toLocaleDateString(undefined, {
    month: "2-digit",
    day: "2-digit",
    ...tz,
  });
  return `${date} ${hhmm}`;
}

const SERVER_DATE_TIME_OPTS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};

/** Full datetime for thread lists; epoch seconds from the API. */
export function formatServerDateTime(
  epochSec: number,
  timeZone?: string,
): string {
  if (!epochSec) return "—";
  return new Date(epochSec * 1000).toLocaleString(undefined, {
    ...SERVER_DATE_TIME_OPTS,
    ...timeZoneOptions(timeZone),
  });
}

/** Full datetime for ISO-8601 API strings (e.g. backup file timestamps). */
export function formatServerIsoDateTime(
  iso: string,
  timeZone?: string,
): string {
  const trimmed = iso.trim();
  if (!trimmed) return "—";
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    ...SERVER_DATE_TIME_OPTS,
    ...timeZoneOptions(timeZone),
  });
}

/** YYYY-MM-DD HH:mm:ss in the given timezone. */
export function formatServerDateTimeSeconds(
  input: Date | string | number,
  timeZone?: string,
): string {
  const d = asDate(input);
  if (!d) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")} ${value(
    "hour",
  )}:${value("minute")}:${value("second")}`;
}
