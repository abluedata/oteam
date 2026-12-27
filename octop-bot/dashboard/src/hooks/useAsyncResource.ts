import { useCallback, useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { apiErrorMessage } from "../utils/apiError";

import { message } from "@/utils/antdMessage";

export interface UseAsyncResourceOptions {
  /** When false, skips fetch and resets to initialValue. */
  enabled?: boolean;
  errorFallback?: string;
  t?: TFunction;
  logLabel?: string;
}

export function useAsyncResource<T>(
  initialValue: T,
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: React.DependencyList,
  options?: UseAsyncResourceOptions,
): {
  data: T;
  loading: boolean;
  refresh: () => Promise<void>;
  setData: React.Dispatch<React.SetStateAction<T>>;
} {
  const [data, setData] = useState<T>(initialValue);
  const [loading, setLoading] = useState(false);
  const initialRef = useRef(initialValue);
  initialRef.current = initialValue;
  const enabled = options?.enabled !== false;

  const pending = useRef<AbortController>();
  const refresh = useCallback(async () => {
    pending.current?.abort();
    if (!enabled) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const next = await fetcher(controller.signal);
      if (!controller.signal.aborted) setData(next);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (options?.logLabel) {
        console.error(`[${options.logLabel}]`, error);
      } else {
        console.error(error);
      }
      if (options?.errorFallback) {
        message.error(apiErrorMessage(error, options.errorFallback, options.t));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);

  useEffect(() => {
    // Never show one expert's rows while another expert is loading.
    setData(initialRef.current);
    void refresh();
    return () => pending.current?.abort();
  }, [refresh]);

  return { data, loading, refresh, setData };
}
