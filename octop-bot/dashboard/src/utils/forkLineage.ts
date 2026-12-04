export interface ForkLineageRecord {
  forkedThreadId: string;
  sourceThreadId: string;
  sourceTitle: string;
  agentId: string;
  copiedMessages: number;
  createdAt: number;
  dismissed?: boolean;
}

const STORAGE_KEY = "oteam:fork-lineage:v1";
const MAX_ENTRIES = 50;

export function readForkLineageMap(): Record<string, ForkLineageRecord> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeForkLineageMap(map: Record<string, ForkLineageRecord>): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.createdAt ?? 0) - (a[1]?.createdAt ?? 0))
      .slice(0, MAX_ENTRIES);
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries)),
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function saveForkLineage(record: ForkLineageRecord): void {
  if (
    !record.forkedThreadId ||
    !record.sourceThreadId ||
    record.forkedThreadId === record.sourceThreadId
  ) {
    return;
  }
  const map = readForkLineageMap();
  map[record.forkedThreadId] = record;
  writeForkLineageMap(map);
}

export function getForkLineage(threadId: string | null | undefined): ForkLineageRecord | null {
  if (!threadId) return null;
  const map = readForkLineageMap();
  return map[threadId] ?? null;
}

export function dismissForkLineage(threadId: string): void {
  if (!threadId) return;
  const map = readForkLineageMap();
  if (!map[threadId]) return;
  map[threadId] = { ...map[threadId], dismissed: true };
  writeForkLineageMap(map);
}
