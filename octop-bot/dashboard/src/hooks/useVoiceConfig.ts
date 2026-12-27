import { useCallback, useEffect, useState } from "react";
import { voiceApi, type ActiveVoice } from "../api/modules/voice";

let cachedActive: ActiveVoice | null = null;
let inflight: Promise<ActiveVoice> | null = null;
let refreshedAt = 0;

/** Read the cached voice config synchronously (no network). */
export function cachedActiveVoice(): ActiveVoice | null {
  return cachedActive;
}

export async function fetchActiveVoice(force = false): Promise<ActiveVoice> {
  // The server-wide voice provider is the same across chat composers.
  if (!force && cachedActive && Date.now() - refreshedAt < 30_000)
    return cachedActive;
  if (!force && inflight) return inflight;
  const request = voiceApi.getActive();
  inflight = request;
  try {
    const active = await request;
    if (inflight === request) {
      cachedActive = active;
      refreshedAt = Date.now();
    }
    return active;
  } finally {
    if (inflight === request) inflight = null;
  }
}

export function invalidateVoiceConfigCache() {
  cachedActive = null;
  inflight = null;
}

export function useVoiceConfig() {
  const [active, setActive] = useState<ActiveVoice>(
    () =>
      cachedActiveVoice() ?? {
        stt: "browser",
        tts: "browser",
        stt_realtime: false,
      },
  );
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (force = true) => {
    setLoading(true);
    try {
      const next = await fetchActiveVoice(force);
      setActive(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh(false).catch(() => undefined);
  }, [refresh]);

  return { active, loading, refresh };
}
