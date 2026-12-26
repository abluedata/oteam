import { useCallback, useEffect, useRef, useState } from "react";

export function useSessionScroll(
  sessionKey: string | null,
  watchDeps: readonly unknown[],
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      pinnedToBottomRef.current = true;
      setShowScrollBottom(false);
    }
  }, []);

  useEffect(() => {
    setShowScrollBottom(false);
    pinnedToBottomRef.current = true;
    scrollToBottom();
  }, [sessionKey, scrollToBottom]);

  useEffect(() => {
    if (pinnedToBottomRef.current) scrollToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, watchDeps);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distance <= 80;
    setShowScrollBottom(distance > 120);
  }, []);

  return {
    scrollRef,
    showScrollBottom,
    scrollToBottom,
    handleScroll,
  };
}
