import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "../../../public/oteam-loading/index.js";
import PageLoading from "../PageLoading";
import BrandLoading from "./index";

describe("Oteam loading surfaces", () => {
  afterEach(() => document.documentElement.removeAttribute("data-theme"));

  it("keeps a localised status and the vector wordmark without Canvas", () => {
    const { rerender } = render(<BrandLoading viewport label="正在登录…" />);
    const status = screen.getByRole("status");
    const loader = status.querySelector("oteam-loading")!;
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(loader.textContent).toBe("正在登录");
    expect(
      loader.shadowRoot?.querySelector('svg[aria-label="Oteam"]'),
    ).toBeTruthy();
    expect(loader.shadowRoot?.querySelector("canvas")?.hidden).toBe(true);
    rerender(<BrandLoading viewport label="Checking setup status..." />);
    expect(loader.textContent).toBe("Checking setup status");
    expect(loader.shadowRoot?.querySelectorAll(".dots i")).toHaveLength(3);
  });

  it("tracks the app theme while mounted and stops observing on removal", async () => {
    const { unmount } = render(<PageLoading />);
    const loader = screen.getByRole("status").querySelector("oteam-loading")!;
    expect(loader.textContent).toBe("common.loading");
    document.documentElement.dataset.theme = "dark";
    await waitFor(() => expect(loader).toHaveAttribute("dark"));
    unmount();
    document.documentElement.dataset.theme = "light";
    await Promise.resolve();
    expect(loader).toHaveAttribute("dark");
  });
});
