import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ResourceCredential from "./ResourceCredential";

const api = vi.hoisted(() => ({
  saveCredential: vi.fn(async () => undefined),
  forgetCredential: vi.fn(async () => undefined),
}));
vi.mock("../../api/modules/egoBrowser", () => ({ egoApi: api }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const page = {
  page_id: "one",
  name: "Portal",
  url: "https://portal.example/login",
  resource: "east",
  version: 3,
  access: "control" as const,
  autofill: { configured: false, enabled: false },
};
const props = {
  agent: "a",
  write: (fn: () => Promise<unknown>) => void fn(),
  supported: true,
};
it("offers manual login and removal without soliciting passwords on unsupported hosts", () => {
  const stored = { ...page, autofill: { configured: true, enabled: false } };
  render(<ResourceCredential {...props} supported={false} page={stored} />);
  expect(screen.getByText("ego.manualLogin")).toBeTruthy();
  expect(screen.getByText("ego.forgetCredential")).toBeTruthy();
  expect(screen.queryByText("ego.replaceCredential")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
});
it("starts off, stores once, clears the input and toggles without resending the password", async () => {
  const { rerender } = render(<ResourceCredential {...props} page={page} />);
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByText("ego.setCredential"));
  fireEvent.change(screen.getByLabelText("ego.password"), {
    target: { value: "test-value" },
  });
  fireEvent.click(screen.getByText("ego.saveCredential"));
  await waitFor(() =>
    expect(screen.queryByLabelText("ego.password")).toBeNull(),
  );
  expect(api.saveCredential).toHaveBeenCalledWith("a", page, false, {
    username: "",
    password: "test-value",
  });
  const saved = { ...page, autofill: { configured: true, enabled: false } };
  rerender(<ResourceCredential {...props} page={saved} />);
  fireEvent.click(screen.getByRole("switch"));
  expect(api.saveCredential).toHaveBeenLastCalledWith("a", saved, true);
  fireEvent.click(screen.getByText("ego.forgetCredential"));
  fireEvent.click(await screen.findByText("OK"));
  await waitFor(() =>
    expect(api.forgetCredential).toHaveBeenCalledWith("a", saved),
  );
});
it("never displays a credential error from the transport verbatim", async () => {
  api.saveCredential.mockRejectedValueOnce(new Error("test-value"));
  render(<ResourceCredential {...props} page={page} />);
  fireEvent.click(screen.getByText("ego.setCredential"));
  fireEvent.change(screen.getByLabelText("ego.password"), {
    target: { value: "test-value" },
  });
  fireEvent.click(screen.getByText("ego.saveCredential"));
  expect(await screen.findByText("ego.credentialError")).toBeTruthy();
  expect(screen.queryByText(/test-value/)).toBeNull();
});
