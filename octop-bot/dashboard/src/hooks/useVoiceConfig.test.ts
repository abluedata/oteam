import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { voiceApi } from "../api/modules/voice";
import {
  fetchActiveVoice,
  invalidateVoiceConfigCache,
  useVoiceConfig,
} from "./useVoiceConfig";

vi.mock("../api/modules/voice", () => ({ voiceApi: { getActive: vi.fn() } }));
const voice = { stt: "browser", tts: "local" };
const load = vi.mocked(voiceApi.getActive);
afterEach(() => {
  invalidateVoiceConfigCache();
  load.mockReset();
});
it("shares a pending read and reuses it on rapid chat remounts, until settings change", async () => {
  load.mockResolvedValue(voice);
  const first = fetchActiveVoice();
  const mounted = renderHook(useVoiceConfig);
  await act(async () => {
    await first;
  });
  await waitFor(() => expect(mounted.result.current.loading).toBe(false));
  mounted.unmount();
  const next = renderHook(useVoiceConfig);
  await waitFor(() => expect(next.result.current.active).toEqual(voice));
  expect(load).toHaveBeenCalledTimes(1);
  invalidateVoiceConfigCache();
  await fetchActiveVoice();
  expect(load).toHaveBeenCalledTimes(2);
});

it("retries after errors and ignores an old response after a settings edit", async () => {
  load.mockRejectedValueOnce(new Error("offline"));
  await expect(fetchActiveVoice()).rejects.toThrow("offline");
  let resolve!: (v: typeof voice) => void;
  load.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const previous = fetchActiveVoice();
  invalidateVoiceConfigCache();
  const changed = { ...voice, tts: "new" };
  load.mockResolvedValue(changed);
  await expect(fetchActiveVoice()).resolves.toEqual(changed);
  resolve(voice);
  await previous;
  await expect(fetchActiveVoice()).resolves.toEqual(changed);
});
