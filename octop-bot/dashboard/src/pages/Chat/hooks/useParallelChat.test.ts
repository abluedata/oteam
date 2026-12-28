import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  organizationMessagesApi,
  type ParallelReply,
} from "../../../api/modules/organizationMessages";
import type { ChatMessage } from "./sseHelpers";
import { useParallelChat } from "./useParallelChat";
import { extractDispatchProposal } from "../utils/dispatchProposal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/utils/antdMessage", () => ({
  message: { info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

function setup() {
  const submit = vi.spyOn(organizationMessagesApi, "parallel");
  const props = {
    enabled: true,
    threadId: "t1",
    agentId: "chief",
    userId: 5,
    privateChat: true,
    pending: false,
    readOnly: false,
    messages: [
      {
        id: "m1",
        role: "assistant",
        content: "正在整理",
        status: "streaming",
        timestamp: 1,
      },
    ] as ChatMessage[],
    sharedTurnBusy: vi.fn(() => false),
    tryCoordinate: vi.fn((): Promise<boolean> | null => null),
    enqueue: vi.fn<Parameters<typeof useParallelChat>[0]["enqueue"]>(
      () => "ok",
    ),
    refresh: vi.fn(),
  };
  return {
    ...renderHook(useParallelChat, { initialProps: props }),
    props,
    submit,
  };
}

afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("private messages during an active turn", () => {
  it("leaves the canonical revision to the original socket without a second exchange", async () => {
    const { result, submit, props } = setup();
    submit.mockImplementationOnce(async (body) => ({
      kind: "steered",
      message_id: "parallel-" + body.command_id,
      text: "正在改稿",
    }));
    await act(async () => {
      result.current.send({ text: "改成需求稿" });
    });
    expect(result.current.messages).toEqual(props.messages);
    expect(props.enqueue).not.toHaveBeenCalled();
  });
  it("restores a pending exchange in the same tab without storing the private text or sending it twice", async () => {
    const pending = vi.spyOn(organizationMessagesApi, "parallelPending");
    const { props, result, submit, unmount } = setup();
    expect(pending).not.toHaveBeenCalled();
    const question = "验收材料在这里";
    const text = "请指定原任务";
    submit.mockImplementationOnce(async (body) => ({
      kind: "clarify",
      message_id: "parallel-" + body.command_id,
      text,
    }));
    await act(async () => {
      result.current.send({ text: question });
    });
    expect(JSON.stringify(sessionStorage)).not.toContain(question);
    expect(JSON.stringify(sessionStorage)).not.toContain(text);
    const id = "parallel-" + submit.mock.calls[0][0].command_id;
    unmount();
    pending.mockResolvedValueOnce([
      {
        message_id: id,
        text: question,
        timestamp: 1234,
        reply: { kind: "clarify", message_id: id, text },
      },
    ]);
    const reload = renderHook(useParallelChat, {
      initialProps: { ...props, userId: 7 },
    });
    expect(pending).not.toHaveBeenCalled();
    reload.rerender(props);
    await waitFor(() =>
      expect(reload.result.current.messages.at(-1)?.content).toBe(text),
    );
    expect(reload.result.current.messages.at(-2)?.content).toBe(question);
    expect(submit).toHaveBeenCalledTimes(1);
    reload.rerender({ ...props, messages: reload.result.current.messages });
    reload.unmount();
    renderHook(useParallelChat, { initialProps: props });
    expect(pending).toHaveBeenCalledTimes(1);
  });

  it.each(["answer", "steered"] as const)(
    "recovers an unfinished %s after reload without resubmitting",
    async (kind) => {
      vi.useFakeTimers();
      const pending = vi.spyOn(organizationMessagesApi, "parallelPending");
      const { props, result, submit, unmount } = setup();
      let finish!: (value: ParallelReply) => void;
      submit.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      act(() => {
        result.current.send({ text: "正在处理的问题" });
      });
      const id = "parallel-" + submit.mock.calls[0][0].command_id;
      const row = { message_id: id, text: "正在处理的问题", timestamp: 456 };
      const reply: ParallelReply = {
        kind,
        message_id: id,
        text: "已处理",
      };
      unmount();
      pending
        .mockResolvedValueOnce([{ ...row, reply: null }])
        .mockResolvedValueOnce([{ ...row, reply }]);
      const reload = renderHook(useParallelChat, { initialProps: props });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reload.result.current.messages.at(-1)?.content).toBe(
        "chat.parallel.pending",
      );
      await act(async () => {
        finish(reply);
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(reload.result.current.messages.map((m) => m.content)).toEqual(
        kind === "steered" ? ["正在整理"] : ["正在整理", row.text, reply.text],
      );
      expect(pending).toHaveBeenLastCalledWith(
        props.threadId,
        expect.anything(),
        [id],
      );
      expect(pending).toHaveBeenCalledTimes(2);
      expect(submit).toHaveBeenCalledTimes(1);
    },
  );

  it("starts a question and independent job immediately, with out-of-order receipts and the original stream untouched", async () => {
    const { props, result, submit } = setup();
    let finish!: (r: ParallelReply) => void;
    submit
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementationOnce(async (body) => ({
        kind: "accepted",
        message_id: "parallel-" + body.command_id,
        text: "已受理",
        tool: "octop_bot_delegate",
        receipt: { accepted: true, task_ids: ["test"] },
      }));
    act(() => {
      expect(result.current.send({ text: "刚才那是什么意思？" })).toBe("ok");
      expect(result.current.send({ text: "另开一个任务，检查文档" })).toBe(
        "ok",
      );
    });
    expect(props.enqueue).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledTimes(2);
    const [first, second] = submit.mock.calls.map(([body]) => body);
    expect(first.command_id).not.toBe(second.command_id);
    expect(first.source_id).toBe("t1");
    await waitFor(() => expect(props.refresh).toHaveBeenCalledTimes(1));
    expect(result.current.messages.map((m) => m.content)).toContain("已受理");
    await act(async () =>
      finish({
        kind: "answer",
        message_id: "parallel-" + first.command_id,
        text: "解释",
      }),
    );
    expect(
      result.current.messages.map((m) => m.content).filter(Boolean),
    ).toEqual([
      "正在整理",
      "刚才那是什么意思？",
      "解释",
      "另开一个任务，检查文档",
      "已受理",
    ]);
    expect(props.messages).toHaveLength(1);
    expect(props.messages[0].status).toBe("streaming");
  });

  it("keeps the receipt with its owner and thread and retires the local copy on history refresh", async () => {
    const { props, result, submit, rerender } = setup();
    let finish!: (r: ParallelReply) => void;
    submit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      result.current.send({ text: "请解释" });
    });
    const mid = "parallel-" + submit.mock.calls[0][0].command_id;
    rerender({ ...props, threadId: "t2" });
    await act(async () =>
      finish({ kind: "answer", message_id: mid, text: "答复" }),
    );
    expect(result.current.messages).toEqual(props.messages);
    rerender({ ...props, userId: 6 });
    expect(result.current.messages).toEqual(props.messages);
    rerender(props);
    expect(result.current.messages.at(-1)?.content).toBe("答复");
    const saved = result.current.messages;
    rerender({ ...props, messages: saved });
    expect(result.current.messages).toEqual(saved);
    rerender(props);
    expect(result.current.messages).toEqual(props.messages);
  });

  it("uses the existing confirmation card with an anchored source", async () => {
    const { result, submit } = setup();
    submit.mockImplementationOnce(async (body) => ({
      kind: "proposal",
      message_id: "parallel-" + body.command_id,
      text: "确认",
      tool: "octop_bot_delegate",
      receipt: {
        type: "dispatch_proposal",
        proposal_id: "p",
        version: 1,
        title: "待确认",
        summary: "请确认",
      },
    }));
    act(() => {
      result.current.send({ text: "请检查" });
    });
    await waitFor(() =>
      expect(result.current.messages.at(-1)?.content).toBe("确认"),
    );
    expect(
      extractDispatchProposal(result.current.messages[2])?.proposal_id,
    ).toBe("p");
  });

  it("keeps the whole question and the upload digest, and queues unsupported files", async () => {
    const { result, props, submit } = setup();
    submit.mockImplementation(async (body) => ({
      message_id: "parallel-" + body.command_id,
      kind: "answer",
      text: "30 天",
    }));
    const text = "订".repeat(12000);
    const file = {
      kind: "file" as const,
      url: "preview",
      filename: "orders.txt",
      mediaType: "text/plain",
      workspacePath: "inbound/orders.txt",
      textHandoff: true,
      textDigest: "a".repeat(64),
    };
    await act(async () => {
      result.current.send({ text });
      result.current.send({ text: "查附件", attachments: [file] });
      result.current.send({
        text: "查附件",
        attachments: [{ ...file, workspacePath: "inbound/copy.txt" }],
      });
      result.current.send({ text: text + "订" });
      result.current.send({
        text: "查附件",
        attachments: [{ ...file, textHandoff: false }],
      });
      result.current.send({ text: "查附件", attachments: [file, file] });
    });
    expect(submit).toHaveBeenCalledTimes(3);
    expect(submit.mock.calls[0][0].text).toBe(text);
    expect(submit.mock.calls[1][0]).toMatchObject({
      text: "查附件",
      attachment: {
        filename: "orders.txt",
        workspace_path: "inbound/orders.txt",
        sha256: file.textDigest,
      },
    });
    expect(
      result.current.messages.find((m) => m.content === "查附件")?.attachments,
    ).toEqual([file]);
    expect(props.enqueue).toHaveBeenCalledTimes(3);
  });

  it("preserves FIFO and explicit shortcuts for unsupported inputs and honors a deliberate defer", async () => {
    const { props, result, submit, rerender } = setup();
    props.tryCoordinate.mockResolvedValueOnce(true);
    await expect(result.current.send({ text: "派活：写清单" })).resolves.toBe(
      true,
    );
    result.current.send({ text: "等前面结束" }, true);
    result.current.send({
      text: "看附件",
      attachments: [{ name: "a" } as never],
    });
    result.current.send({ text: "/compact" });
    result.current.send({
      text: "带技能",
      composerContext: { skills: ["doc"] },
    });
    result.current.send({
      text: "带连接器",
      composerContext: { connectors: ["drive"] },
    });
    result.current.send({
      text: "知识库",
      composerContext: { knowledgeBaseIds: ["k"] },
    });
    rerender({ ...props, privateChat: false });
    expect(result.current.active).toBe(false);
    result.current.send({ text: "另一个会话" });
    expect(props.enqueue).toHaveBeenCalledTimes(7);
    expect(props.enqueue.mock.calls.at(-1)?.[0]).toMatchObject({
      botBrowser: false,
    });
    props.sharedTurnBusy.mockReturnValue(true);
    expect(result.current.send({ text: "共享会话" })).toBe("empty");
    expect(submit).not.toHaveBeenCalled();
  });

  it("blocks pending approvals before shortcuts, and sends read-only requests with their restriction", async () => {
    const { props, result, submit, rerender } = setup();
    rerender({ ...props, pending: true });
    expect(result.current.send({ text: "派活：整理" })).toBe("empty");
    expect(props.tryCoordinate).not.toHaveBeenCalled();
    rerender({ ...props, readOnly: true });
    submit.mockImplementationOnce(async (b) => ({
      kind: "answer",
      message_id: "parallel-" + b.command_id,
      text: "答复",
    }));
    await act(async () => {
      result.current.send({ text: "普通问题", modelRef: "stub/test" });
    });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ read_only: true, model_ref: "stub/test" }),
    );
  });

  it("queues only a confirmed idle race, never retries a lost acknowledgement as a new job", async () => {
    const { props, result, submit } = setup();
    submit
      .mockImplementationOnce(async (b) => ({
        kind: "inactive",
        message_id: "parallel-" + b.command_id,
      }))
      .mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      result.current.send({ text: "刚好结束" });
    });
    expect(props.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ text: "刚好结束", botBrowser: true }),
      true,
    );
    await act(async () => {
      result.current.send({ text: "发出去了吗" });
    });
    expect(props.enqueue).toHaveBeenCalledTimes(1);
    expect(result.current.messages.at(-2)?.content).toBe("发出去了吗");
    expect(result.current.messages.at(-1)?.status).toBe("error");
  });
});
