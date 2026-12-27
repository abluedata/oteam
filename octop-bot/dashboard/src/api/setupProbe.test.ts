import { afterEach, expect, it, vi } from "vitest";
import { probeSetupRequired } from "./setupProbe";
import { authApi, invalidateAuthStatusCache } from "./modules/auth";

vi.mock("./config", () => ({ getApiUrl: (path: string) => "/api" + path }));
vi.mock("../i18n", () => ({ default: { language: "zh" } }));

afterEach(() => {
  vi.unstubAllGlobals();
  invalidateAuthStatusCache();
  localStorage.clear();
  sessionStorage.clear();
});

it("shares a pending setup check with sign-in and never caches a completed install check", async () => {
  let finish!: (r: Response) => void;
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const labelCheck = probeSetupRequired();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const authCheck = authApi.getAuthStatus();
  expect(fetcher).toHaveBeenCalledOnce();
  finish(Response.json({ setup_required: true, wizard_in_progress: true }));
  expect(await labelCheck).toBe(true);
  expect((await authCheck).wizard_in_progress).toBe(true);
  fetcher.mockResolvedValueOnce(Response.json({ setup_required: false }));
  expect(await probeSetupRequired()).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("does not load labels if checking setup failed", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  expect(await probeSetupRequired()).toBe(true);
});
