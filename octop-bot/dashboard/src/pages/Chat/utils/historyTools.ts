import type { ChatMessage } from "../hooks/sseHelpers";
import {
  isPlaceholderToolName,
  preferToolName,
} from "../hooks/toolDisplayNames";

/** ACP can repeat a call after approval. Keep its first position and final result. */
export function mergeHistoryTools(rows: ChatMessage[]): ChatMessage[] {
  const merged: ChatMessage[] = [];
  const indexes = new Map<string, number>();
  for (const row of rows) {
    if (row.role === "user") indexes.clear();
    const tool = row.toolData;
    if (!tool) {
      merged.push(row);
      continue;
    }
    const key = tool.callId && `${row.speakerAgentId ?? ""}\0${tool.callId}`;
    const index = key ? indexes.get(key) : undefined;
    if (index === undefined) {
      if (key) indexes.set(key, merged.length);
      merged.push(row.role === "tool" ? { ...row, role: "assistant" } : row);
      continue;
    }
    const first = merged[index];
    const previous = first.toolData;
    const args = previous?.arguments?.trim();
    const result = tool.output !== undefined || row.status === "error";
    merged[index] = {
      ...first,
      toolData: {
        ...previous,
        name: preferToolName(tool.name, previous?.name),
        displayName: isPlaceholderToolName(tool.name)
          ? previous?.displayName
          : tool.displayName || previous?.displayName,
        arguments:
          !args || args === "{}"
            ? tool.arguments || previous?.arguments
            : previous?.arguments,
        ...(result && {
          output: tool.output,
          errorCode: tool.errorCode,
          returnCode: tool.returnCode,
          ...(tool.artifact != null && { artifact: tool.artifact }),
        }),
      },
      ...(result && { status: row.status, errorInfo: row.errorInfo }),
      ...(tool.output !== undefined &&
        first.hitlData?.status === "pending" && {
          hitlData: row.hitlData,
        }),
    };
  }
  return merged;
}

/** Only one user turn can cross a page boundary. Leave the rest of the transcript intact. */
export function joinHistoryPages(older: ChatMessage[], newer: ChatMessage[]) {
  if (!older.length || !newer.length || newer[0].role === "user")
    return [...older, ...newer];
  const start = older.findLastIndex((row) => row.role === "user") + 1;
  const next = newer.findIndex((row) => row.role === "user");
  const end = next < 0 ? newer.length : next;
  return [
    ...older.slice(0, start),
    ...mergeHistoryTools([...older.slice(start), ...newer.slice(0, end)]),
    ...newer.slice(end),
  ];
}
