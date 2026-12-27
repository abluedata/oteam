import { webcrypto } from "node:crypto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { it, expect, vi, afterEach } from "vitest";
import { RemoteWorkspace } from "./RemoteWorkspace";

vi.mock("../../api/modules/remote/identity", () => ({
  journalKey: vi.fn().mockImplementation(async () => key),
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
let key: CryptoKey;
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});
it("opens the created phone chat when the directory updates and sends the next message there", async () => {
  vi.stubGlobal("crypto", webcrypto);
  key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const api = {
    snapshot: vi.fn(),
    command: vi.fn(),
    subscribe: vi.fn(),
    lookup: vi.fn(),
  };
  const snapshot = {
    generation: 1,
    requirements_version: 1,
    through_seq: 1,
    stream_id: "chat",
    epoch: 1,
    messages: [
      { message_id: "m", speaker_id: "helper", text: "Read 4 files." },
    ],
    steps: [],
    appends: [],
  };
  const assistant = {
    target_type: "assistant",
    target_id: "helper",
    title: "Writer",
    capabilities: ["start"],
    status: "ready",
  };
  const thread = {
    target_type: "thread",
    target_id: "new-thread",
    title: "Draft",
    capabilities: ["pair", "reply"],
    status: "completed",
    run_id: "history:T",
  };
  api.command.mockImplementation(async (command) => ({
    ...command,
    run_id: command.run_id ?? thread.target_id,
    status: "accepted",
  }));
  api.snapshot.mockResolvedValue({ ...snapshot, ...thread, pending: [] });
  const view = (created: boolean) => (
    <MemoryRouter>
      <RemoteWorkspace
        api={api}
        identity="phone:1"
        targets={created ? [assistant, thread] : [assistant]}
        onDenied={vi.fn()}
      />
    </MemoryRouter>
  );
  const ui = render(view(false));
  fireEvent.change(await screen.findByRole("textbox"), {
    target: { value: "Draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "remote.newChat" }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "start",
        target_id: "helper",
        text: "Draft",
      }),
    ),
  );
  ui.rerender(view(true));
  await screen.findByText("Read 4 files.");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Revise" },
  });
  fireEvent.click(screen.getByRole("button", { name: "remote.action.reply" }));
  await waitFor(() =>
    expect(api.command).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "reply",
        target_id: "new-thread",
        run_id: "history:T",
        text: "Revise",
      }),
    ),
  );
});
