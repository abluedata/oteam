import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { Tooltip } from "antd";
import { TextCursorInput } from "lucide-react";
import { useTranslation } from "react-i18next";
import { textAssistApi } from "../api/modules/textAssist";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { stripThinkingTags } from "../pages/Chat/utils/chatAttachments";
import styles from "./PromptCompletion.module.less";

const changed = "oteam-completion-change";
const memory = new Map<string, boolean>();

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

function usePreference() {
  const key = `oteam:completion:${useCurrentUser()?.id ?? "guest"}`;
  const enabled = useSyncExternalStore(subscribe, () => {
    try {
      return memory.get(key) ?? localStorage.getItem(key) === "1";
    } catch {
      return memory.get(key) ?? false;
    }
  });
  function toggle() {
    try {
      localStorage.setItem(key, enabled ? "0" : "1");
      memory.delete(key);
    } catch {
      memory.set(key, !enabled);
    }
    window.dispatchEvent(new Event(changed));
  }
  return { enabled, toggle, key };
}

export function CompletionToggle({
  className = styles.icon,
  onClose,
}: {
  className?: string;
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const { enabled, toggle } = usePreference();
  const label = t("chat.completion.label");
  const title = t(
    enabled ? "chat.completion.disable" : "chat.completion.enable",
  );
  const button = (
    <button
      type="button"
      className={`${className} ${styles.toggle}`}
      aria-label={label}
      aria-pressed={enabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        toggle();
        onClose?.();
      }}
    >
      <TextCursorInput size={16} />
      {onClose && (
        <>
          <span>{label}</span>
          <span className={styles.state}>
            {t(enabled ? "chat.completion.on" : "chat.completion.off")}
          </span>
        </>
      )}
    </button>
  );
  return onClose ? button : <Tooltip title={title}>{button}</Tooltip>;
}

interface Turn {
  role: string;
  content?: string;
  text?: string;
  toolData?: unknown;
  hitlData?: unknown;
  status?: string;
}

function recentDialogue(messages: readonly Turn[]) {
  const lines: string[] = [];
  for (let i = messages.length - 1; i >= 0 && lines.length < 6; i--) {
    const m = messages[i];
    if (
      (m.role !== "user" && m.role !== "assistant") ||
      m.toolData ||
      m.hitlData ||
      m.status === "streaming" ||
      m.status === "error"
    )
      continue;
    const body = stripThinkingTags(m.content ?? m.text ?? "").slice(-320);
    if (body) lines.unshift(`${m.role}: ${body}`);
  }
  return lines.join("\n").slice(-1600);
}

// Prefer the longest match. Recent turns break ties without any model call.
function localContinuation(draft: string, recent: string) {
  const tail = draft.slice(-32);
  const lines = recent.split("\n").reverse();
  for (let i = 0; i <= tail.length - 2; i++) {
    const part = tail.slice(i);
    if (part.trim().length < 2) break;
    for (const line of lines) {
      const body = line.replace(/^(user|assistant): /, "");
      const start = body.lastIndexOf(part);
      if (start < 0) continue;
      const suffix = body
        .slice(start + part.length)
        .split(/(?<=[。！？!?])/u, 1)[0];
      if (suffix.trim() && suffix.length <= 80) return suffix;
    }
  }
  return "";
}

function atEnd(box: HTMLTextAreaElement) {
  return box.selectionStart === box.value.length;
}

export function usePromptCompletion({
  scope,
  draft,
  messages,
  disabled,
  agentId,
  apply,
}: {
  scope: string;
  draft: string;
  messages?: readonly Turn[];
  disabled?: boolean;
  agentId?: string | null;
  apply: (value: string) => void;
}) {
  const { t } = useTranslation();
  const { enabled, key } = usePreference();
  const [edit, setEdit] = useState<{ scope: string; value: string } | null>(
    null,
  );
  const [composing, setComposing] = useState(false);
  const [remote, setRemote] = useState("");
  const recent = useMemo(
    () => (enabled && messages ? recentDialogue(messages) : ""),
    [enabled, messages],
  );
  useLayoutEffect(() => {
    setEdit(null);
    setComposing(false);
  }, [key, scope]);

  const active =
    enabled &&
    !disabled &&
    !composing &&
    edit?.scope === scope &&
    edit.value === draft &&
    draft.trim().length >= 2 &&
    !/^\s*\//.test(draft) &&
    !/(?:^|\s)@\S*$/.test(draft) &&
    !draft.endsWith("\n");
  const local = active ? localContinuation(draft, recent) : "";

  useLayoutEffect(() => {
    setRemote("");
    if (!active || local) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await textAssistApi.assist(
          {
            kind: "chat.completion",
            text: draft.slice(-400),
            context: { recent },
            ...(agentId ? { agent_id: agentId } : {}),
          },
          controller.signal,
        );
        if (!controller.signal.aborted) setRemote(result.text);
      } catch {
        // Suggestions are optional. A cancelled or unavailable model leaves typing alone.
      }
    }, 600);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [active, agentId, scope, draft, recent, local]);

  const suffix = active ? local || remote : "";
  const dismiss = () => setEdit(null);
  function accept() {
    if (!suffix) return;
    dismiss();
    apply(draft + suffix);
  }
  const inputProps = {
    onChangeCapture(event: SyntheticEvent<HTMLTextAreaElement>) {
      const box = event.currentTarget;
      setEdit(atEnd(box) ? { scope, value: box.value } : null);
    },
    onBlurCapture() {
      dismiss();
      setComposing(false);
    },
    onSelectCapture(event: SyntheticEvent<HTMLTextAreaElement>) {
      if (!atEnd(event.currentTarget)) dismiss();
    },
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
    onKeyDownCapture(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (
        !active ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (event.key === "Escape") {
        dismiss();
        if (!suffix) return;
      } else if (event.key === "Tab" && suffix && atEnd(event.currentTarget)) {
        accept();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
  const preview = suffix && (
    <div className={styles.preview} aria-live="polite">
      <button
        type="button"
        tabIndex={-1}
        title={t("chat.completion.accept")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={accept}
      >
        <TextCursorInput size={14} />
        <span>{suffix}</span>
        <kbd>Tab</kbd>
      </button>
    </div>
  );
  return { inputProps, preview };
}
