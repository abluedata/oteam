import { useCallback, useEffect, useState } from "react";
import {
  clearTourSpotlights,
  markTourStepDoneInStore,
  patchTourState,
  readTourState,
  subscribeTourState,
  type AiTeamTourSnapshot,
  type TourStepDef,
  type TourStepId,
} from "./aiTeamUtils";

const INACTIVE_TOUR: AiTeamTourSnapshot = {
  active: false,
  minimized: false,
  stepIdx: 0,
  completed: [],
};

/**
 * Canonical cross-route guided tour state subscription shared by
 * ``AiTeamWorkspace`` and ``useChatTeamBridge``.
 */
export function useAiTeamTourState(userId: number | null, enabled = true) {
  const [tourState, setTourState] = useState<AiTeamTourSnapshot>(() =>
    enabled ? readTourState(userId) : INACTIVE_TOUR,
  );

  useEffect(() => {
    if (!enabled) return undefined;
    setTourState(readTourState(userId));
    return subscribeTourState(userId, setTourState);
  }, [enabled, userId]);

  const setMinimized = useCallback(
    (minimized: boolean) => {
      setTourState(patchTourState(userId, { minimized }));
    },
    [userId],
  );

  const setActive = useCallback(
    (active: boolean) => {
      setTourState((prev) =>
        patchTourState(userId, {
          active,
          minimized: active ? prev.minimized : false,
        }),
      );
      if (!active) clearTourSpotlights();
    },
    [userId],
  );

  const updateTour = useCallback(
    (
      updater:
        | Partial<AiTeamTourSnapshot>
        | ((prev: AiTeamTourSnapshot) => AiTeamTourSnapshot),
    ) => {
      const next = patchTourState(userId, updater);
      setTourState(next);
      return next;
    },
    [userId],
  );

  const markStepDone = useCallback(
    (
      stepId: TourStepId,
      opts?: { advanceToStepId?: TourStepId; steps?: readonly TourStepDef[] },
    ) => {
      const next = markTourStepDoneInStore(userId, stepId, opts);
      setTourState(next);
      return next;
    },
    [userId],
  );

  return {
    tourState,
    setMinimized,
    setActive,
    updateTour,
    markStepDone,
  };
}
