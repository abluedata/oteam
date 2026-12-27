import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { networkApi } from "../../../api/modules/network";
import NetworkSettings from "./NetworkSettings";

vi.mock("../../../api/modules/network", () => ({
  networkApi: { load: vi.fn(), save: vi.fn(), test: vi.fn() },
}));
const api = vi.mocked(networkApi, true);
const saved = {
  mode: "system" as const,
  proxy: "",
  effective_proxy: "http://127.0.0.1:7890",
  has_ca: true,
  ca_fingerprint: "abcd12345678",
};
const label = (key: string) => "advancedSettings.network." + key;
beforeEach(() => {
  vi.resetAllMocks();
  api.load.mockResolvedValue(saved);
  api.save.mockImplementation(async (body) => ({
    ...saved,
    ...body,
    effective_proxy: body.proxy,
    has_ca: body.ca_pem !== "",
  }));
  api.test.mockResolvedValue({
    ok: true,
    error: "",
    elapsed_ms: 8,
    effective_proxy: "socks5://localhost:1080",
  });
});
it("tests a draft without saving or clearing the saved CA and drops stale results", async () => {
  render(<NetworkSettings />);
  await screen.findByText(/127\.0\.0\.1:7890/);
  fireEvent.click(screen.getByRole("radio", { name: label("manual") }));
  const field = screen.getByLabelText(label("address"));
  fireEvent.change(field, { target: { value: "socks5://localhost:1080" } });
  fireEvent.click(screen.getByRole("button", { name: label("test") }));
  await screen.findByText(new RegExp(label("success")));
  expect(api.test).toHaveBeenCalledWith({
    mode: "manual",
    proxy: "socks5://localhost:1080",
  });
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: label("direct") }));
  expect(screen.queryByText(new RegExp(label("success")))).toBeNull();
  expect(screen.queryByLabelText(label("address"))).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: label("save") }));
  await waitFor(() =>
    expect(api.save).toHaveBeenCalledWith({ mode: "direct", proxy: "" }),
  );
});
it("rejects proxy credentials before sending and preserves the edited address on failure", async () => {
  render(<NetworkSettings />);
  fireEvent.click(await screen.findByRole("radio", { name: label("manual") }));
  const field = screen.getByLabelText(label("address"));
  fireEvent.change(field, {
    target: { value: "http://user:pass@localhost:1234" },
  });
  fireEvent.click(screen.getByRole("button", { name: label("test") }));
  expect(api.test).not.toHaveBeenCalled();
  expect(await screen.findByText(label("invalidProxy"))).toBeVisible();
  fireEvent.change(field, { target: { value: "http://localhost:8080" } });
  api.test.mockResolvedValueOnce({
    ok: false,
    error: "tls",
    elapsed_ms: 12,
    effective_proxy: "",
  });
  fireEvent.click(screen.getByRole("button", { name: label("test") }));
  expect(await screen.findByText(label("errors.tls"))).toBeVisible();
  expect(field).toHaveValue("http://localhost:8080");
});
it("only clears a saved certificate on explicit save", async () => {
  render(<NetworkSettings />);
  fireEvent.click(await screen.findByRole("button", { name: label("remove") }));
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: label("save") }));
  await waitFor(() =>
    expect(api.save).toHaveBeenCalledWith({
      mode: "system",
      proxy: "",
      ca_pem: "",
    }),
  );
});
