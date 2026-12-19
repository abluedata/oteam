import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import {
  coordinationInstruction,
  useChatCoordination,
} from "./useChatCoordination";

afterEach(() => vi.restoreAllMocks());

describe("personal assistant coordination", () => {
  it("requires a handoff marker rather than interpreting ordinary chat", () => {
    expect(coordinationInstruction("你会派活吗？")).toBeNull();
    expect(coordinationInstruction("小 O，派活：整理会议笔记")).toBe(
      "整理会议笔记",
    );
    expect(coordinationInstruction("/delegate draft checklist")).toBe(
      "draft checklist",
    );
  });

  it("submits two separate jobs without waiting for the first receipt", async () => {
    const finished = { group_id: "first" } as LinkedTaskMessage;
    let release!: (task: LinkedTaskMessage) => void;
    const submit = vi
      .spyOn(organizationMessagesApi, "coordinate")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValueOnce({ group_id: "second" } as LinkedTaskMessage);
    const accepted = vi.fn();
    const { result } = renderHook(() =>
      useChatCoordination({
        enabled: true,
        sourceId: "chat-1",
        onAccepted: accepted,
      }),
    );
    act(() => {
      expect(result.current.tryCoordinate("派活：整理笔记", false)).toBe(true);
      expect(result.current.tryCoordinate("派活：整理笔记", false)).toBe(true);
      expect(result.current.tryCoordinate("派活：起草清单", false)).toBe(true);
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0][0].command_id).not.toBe(
      submit.mock.calls[1][0].command_id,
    );
    await waitFor(() =>
      expect(accepted).toHaveBeenCalledWith({ group_id: "second" }),
    );
    act(() => release(finished));
    await waitFor(() => expect(accepted).toHaveBeenLastCalledWith(finished));
  });

  it("reuses the command id after an uncertain handoff", async () => {
    const submit = vi
      .spyOn(organizationMessagesApi, "coordinate")
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue({ group_id: "task" } as LinkedTaskMessage);
    const accepted = vi.fn();
    const { result } = renderHook(() =>
      useChatCoordination({
        enabled: true,
        sourceId: "chat-1",
        onAccepted: accepted,
      }),
    );
    await act(async () => {
      result.current.tryCoordinate("/delegate summarize notes", false);
    });
    await act(async () => {
      result.current.tryCoordinate("/delegate summarize notes", false);
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0][0]).toEqual(submit.mock.calls[1][0]);
    expect(accepted).toHaveBeenCalledTimes(1);
  });
});
