import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("does not probe browser worker registrations in the packaged desktop", async () => {
  const getRegistration = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", {
    serviceWorker: { getRegistration, addEventListener: vi.fn() },
  });
  vi.stubGlobal("octopDesktop", { isDesktop: true });
  await import("./pwa-prompt");
  window.dispatchEvent(new Event("load"));
  expect(getRegistration).not.toHaveBeenCalled();
});

it("continues to record an active worker in the browser", async () => {
  const getRegistration = vi.fn().mockResolvedValue({ active: true });
  vi.stubGlobal("navigator", {
    serviceWorker: { getRegistration, addEventListener: vi.fn() },
  });
  const { getPwaInstallSnapshot } = await import("./pwa-prompt");
  await vi.waitFor(() => expect(getPwaInstallSnapshot().swReady).toBe(true));
  expect(getRegistration).toHaveBeenCalledWith("/");
});
