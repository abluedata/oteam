import { formatMessageTime } from "../../../utils/formatMessageTime";

export interface ParsedMaterialCitation {
  id: string;
  timeLabel: string;
  body: string;
}

export function parseMaterialCitations(
  raw: string | undefined,
  timezone?: string,
): ParsedMaterialCitation[] {
  if (!raw?.trim()) return [];
  const regex = /\[source_message_id=(?:"([^"]+)"|([^\]]+))\]\s*/g;
  const matches = [...raw.matchAll(regex)];
  if (!matches.length) return [{ id: "", timeLabel: "", body: raw.trim() }];
  return matches
    .map((match, idx) => {
      const id = (match[1] || match[2] || "").trim();
      const start = (match.index ?? 0) + match[0].length;
      const end =
        idx + 1 < matches.length
          ? matches[idx + 1].index ?? raw.length
          : raw.length;
      const body = raw.slice(start, end).trim();
      const tsMatch = /^(\d{13})\b/.exec(id);
      const timeLabel = tsMatch
        ? formatMessageTime(Number(tsMatch[1]), timezone)
        : "";
      return { id, timeLabel, body };
    })
    .filter((row) => row.body || row.id);
}

export function jumpToMessageAnchor(id: string): void {
  if (!id || typeof document === "undefined") return;
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(id)
      : id.replace(/"/g, '\\"');
  const el =
    document.querySelector(`[data-message-id="${escaped}"]`) ??
    document.getElementById(`msg-${id}`);
  if (el instanceof HTMLElement) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}
