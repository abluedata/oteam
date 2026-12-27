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

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/utils/antdMessage", () => ({
  message: {
    info: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

afterEach(() => vi.restoreAllMocks());

describe("personal assistant coordination", () => {
  it("keeps shortcuts local and passes natural language to the assistant", () => {
    expect(coordinationInstruction("请找几位专家分别处理再汇总")).toBeNull();
    expect(coordinationInstruction("你会派活吗？")).toBeNull();
    expect(coordinationInstruction("交给团队：安排上线")).toBeNull();
    expect(coordinationInstruction("发布任务：安排上线")).toBeNull();
    expect(coordinationInstruction("小 O，派活：整理会议笔记")).toBe(
      "整理会议笔记",
    );
    expect(coordinationInstruction("/delegate draft checklist")).toBe(
      "draft checklist",
    );
  });

  it("requires an explicit team action and opens personal options only for a bare handoff", async () => {
    const coordinate = vi.spyOn(organizationMessagesApi, "coordinate");
    const configure = vi.fn();
    const { result, rerender } = renderHook(
      (enabled) =>
        useChatCoordination({
          enabled,
          sourceId: "chat-1",
          onConfigure: configure,
          onAccepted: vi.fn(),
        }),
      { initialProps: true },
    );
    await act(async () => {
      expect(
        result.current.tryCoordinate("发布任务：安排上线", false),
      ).toBeNull();
      await expect(
        result.current.tryCoordinate("小 O，交给团队：安排上线", false),
      ).resolves.toBe(false);
      await expect(result.current.tryCoordinate("派活", true)).resolves.toBe(
        false,
      );
      expect(configure).not.toHaveBeenCalled();
      for (const text of ["派活", "派活：", "/delegate"]) {
        await expect(result.current.tryCoordinate(text, false)).resolves.toBe(
          false,
        );
      }
    });
    rerender(false);
    expect(result.current.tryCoordinate("派活", false)).toBeNull();
    expect(result.current.tryCoordinate("派活：整理笔记", false)).toBeNull();
    expect(configure).toHaveBeenCalledTimes(3);
    expect(coordinate).not.toHaveBeenCalled();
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
        onConfigure: vi.fn(),
        onAccepted: accepted,
      }),
    );
    let first!: Promise<boolean> | null;
    await act(async () => {
      first = result.current.tryCoordinate("派活：整理笔记", false);
      await expect(
        result.current.tryCoordinate("派活：整理笔记", false),
      ).resolves.toBe(false);
      await expect(
        result.current.tryCoordinate("派活：起草清单", false),
      ).resolves.toBe(true);
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0][0].command_id).not.toBe(
      submit.mock.calls[1][0].command_id,
    );
    await waitFor(() =>
      expect(accepted).toHaveBeenCalledWith({ group_id: "second" }),
    );
    act(() => release(finished));
    await expect(first).resolves.toBe(true);
    await waitFor(() => expect(accepted).toHaveBeenLastCalledWith(finished));
  });

  it("confirms the same draft after a later message or lost receipt", async () => {
    const accepted = vi.fn();
    const manual = vi.spyOn(organizationMessagesApi, "coordinate");
    const confirm = vi
      .spyOn(organizationMessagesApi, "confirmProposal")
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue({
        group_id: "task",
        source_message_id: "first",
      } as LinkedTaskMessage);
    const { result, rerender } = renderHook(
      (latestMessageId: string) =>
        useChatCoordination({
          enabled: true,
          sourceId: "chat-1",
          latestMessageId,
          onConfigure: vi.fn(),
          onAccepted: accepted,
        }),
      { initialProps: "later" },
    );
    const payload = {
      proposal_id: "p",
      version: 9,
      answers: {},
      workspace_modes: {},
    };
    await act(async () => {
      expect(await result.current.confirmDispatchProposal(payload)).toBe(false);
    });
    rerender("next");
    await act(async () => {
      expect(await result.current.confirmDispatchProposal(payload)).toBe(true);
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0][0]).toEqual({
      ...payload,
      source_id: "chat-1",
    });
    expect(confirm.mock.calls[1][0]).toEqual(confirm.mock.calls[0][0]);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(manual).not.toHaveBeenCalled();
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
        onConfigure: vi.fn(),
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

it.each([
  ["派活：请勿派发任务，比较 A/B", "dispatch_declined", "manualDeclined"],
  [
    "/delegate 比较 A/B，只提供 A：旧版",
    "clarify_missing_material",
    "manualMissingMaterial",
  ],
  [
    "派活：请安排「功能规划助手」整理需求",
    "assistant_required",
    "manualNeedsExpert",
  ],
  ["派活：只读", "clarification_required", "manualNeedsTask"],
])(
  "shows a specific clarification without accepting %s",
  async (text, reason, key) => {
    const { message } = await import("@/utils/antdMessage");
    vi.spyOn(organizationMessagesApi, "coordinate").mockRejectedValue(
      new Error(JSON.stringify({ error: { details: { reason } } })),
    );
    const accepted = vi.fn();
    const { result } = renderHook(() =>
      useChatCoordination({
        enabled: true,
        sourceId: "chat",
        onConfigure: vi.fn(),
        onAccepted: accepted,
      }),
    );
    await expect(result.current.tryCoordinate(text, false)).resolves.toBe(
      false,
    );
    expect(accepted).not.toHaveBeenCalled();
    expect(message.warning).toHaveBeenLastCalledWith("chat.publishTask." + key);
  },
);
