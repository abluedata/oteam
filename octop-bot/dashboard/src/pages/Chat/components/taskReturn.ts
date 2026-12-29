import { useCallback, useState, useEffect, useMemo } from "react";
import { useLocation, type Location } from "react-router-dom";

let origin:
  | {
      key: string;
      group: string;
      top: number;
      panel?: string;
      result?: boolean;
      step?: string | null;
    }
  | undefined;

export function rememberTask(
  key: string,
  group: string,
  card: HTMLElement | null,
  panel?: Pick<NonNullable<typeof origin>, "panel" | "step" | "result">,
) {
  origin = {
    ...panel,
    key,
    group,
    top: card?.getBoundingClientRect().top ?? 0,
  };
}
export function returningTask(location: Location) {
  return origin?.key === location.key ? origin : undefined;
}
function useRestoreCard(location: Location) {
  const target = useMemo(
    () =>
      returningTask(location) ??
      (location.state?.focusTask
        ? { group: location.state.focusTask, top: 120 }
        : undefined),
    [location],
  );
  useEffect(() => {
    if (!target) return;
    let restored = false;
    const restore = () => {
      const card = Array.from(
        document.querySelectorAll<HTMLElement>("[data-task-origin]"),
      ).find(
        (el) =>
          el.dataset.taskOrigin === target.group && el.getClientRects().length,
      );
      if (!card || restored) return;
      restored = true;
      card.scrollIntoView?.({ block: "nearest" });
      for (
        let parent = card.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (
          parent.scrollHeight > parent.clientHeight &&
          /auto|scroll/.test(getComputedStyle(parent).overflowY)
        ) {
          parent.scrollTop += card.getBoundingClientRect().top - target.top;
          break;
        }
      }
      card.focus({ preventScroll: true });
      if (origin === target) origin = undefined;
      observer.disconnect();
    };
    const observer = new MutationObserver(restore);
    observer.observe(document.body, { subtree: true, childList: true });
    const frame = requestAnimationFrame(restore);
    const timer = setTimeout(() => observer.disconnect(), 6000);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [target]);
  return target?.group as string | undefined;
}

export function useTaskReturn(
  sourceId: string | null,
  kind: string,
  agent?: string | null,
) {
  const location = useLocation();
  const returnGroup = useRestoreCard(location);
  const back = useMemo(() => returningTask(location), [location]);
  const [panel, setPanel] = useState<{
    panel?: string;
    step?: string | null;
    result: boolean;
    deliverableOnly?: boolean;
    governance?: boolean;
  }>({ result: false });
  useEffect(() => {
    setPanel({
      panel: back?.panel,
      step: back?.step,
      result: !!back?.result,
      deliverableOnly: !!back?.result,
      governance: false,
    });
  }, [back, sourceId, kind, agent, location.key]);
  const openDetail = useCallback(
    (group: string, step?: string, result = false, governance = false) =>
      setPanel({
        panel: group,
        step,
        result,
        deliverableOnly: result,
        governance: !result && governance,
      }),
    [],
  );
  return { panel, setPanel, openDetail, returnGroup };
}
