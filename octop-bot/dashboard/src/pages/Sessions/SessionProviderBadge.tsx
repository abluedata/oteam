import { Tag } from "antd";
import { Bot, Cpu, Sparkles, TerminalSquare } from "lucide-react";
import type {
  LocalSessionProvider,
  LocalSessionStatus,
} from "../../api/modules/localSessions";

export const LOCAL_SESSION_STATUS_COLOR: Record<LocalSessionStatus, string> = {
  running: "success",
  idle: "processing",
  stopped: "default",
};

const PROVIDER_META: Record<
  LocalSessionProvider,
  { label: string; color: string }
> = {
  antigravity: { label: "Antigravity", color: "blue" },
  codex: { label: "Codex", color: "purple" },
  claude_code: { label: "Claude Code", color: "orange" },
  oteam: { label: "Oteam", color: "cyan" },
};

export function ProviderIcon({
  provider,
  size = 13,
}: {
  provider: LocalSessionProvider;
  size?: number;
}) {
  if (provider === "antigravity") return <Sparkles size={size} />;
  if (provider === "codex") return <TerminalSquare size={size} />;
  if (provider === "claude_code") return <Cpu size={size} />;
  return <Bot size={size} />;
}

export function ProviderTag({
  provider,
  label,
}: {
  provider: LocalSessionProvider;
  label?: string;
}) {
  const meta = PROVIDER_META[provider] ?? PROVIDER_META.oteam;
  return (
    <Tag
      color={meta.color}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        marginInlineEnd: 0,
      }}
    >
      <ProviderIcon provider={provider} size={11} />
      <span>{label || meta.label}</span>
    </Tag>
  );
}

export function formatRelativeAge(updatedAt: number | null): string {
  if (!updatedAt) return "";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - updatedAt);
  if (diffSec < 60) return "<1m";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}
