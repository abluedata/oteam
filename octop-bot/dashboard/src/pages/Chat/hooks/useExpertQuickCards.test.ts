import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { OctopAgent } from "../../../context/AgentContext";
import { useExpertChatWelcome } from "./useExpertQuickCards";

const welcome = vi.hoisted(() => vi.fn());
vi.mock("../../../api/modules/agentChat", () => ({
  agentChatApi: { welcome },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "zh" } }),
}));

it("never offers another expert's previous prompts while switching rapidly", async () => {
  let finish!: (r: unknown) => void;
  welcome
    .mockResolvedValueOnce({
      welcome_message: { zh: "来自甲" },
      quick_prompts: [
        {
          title: { zh: "甲的建议" },
          prompt: { zh: "甲的指令" },
          description: { zh: "一起操作" },
        },
      ],
    })
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ welcome_message: { zh: "来自丙" } });
  const { result, rerender } = renderHook(
    (id: string) => useExpertChatWelcome({ agent_id: id } as OctopAgent),
    { initialProps: "a" },
  );
  await waitFor(() => expect(result.current.welcomeSuffix).toBe("来自甲"));
  expect(result.current.quickCards[0].title).toBe("甲的建议");
  rerender("b");
  expect(result.current.welcomeSuffix).toBeNull();
  expect(result.current.quickCards).toEqual([]);
  rerender("c");
  await waitFor(() => expect(result.current.welcomeSuffix).toBe("来自丙"));
  await act(async () => finish({ welcome_message: { zh: "来自乙" } }));
  expect(result.current.welcomeSuffix).toBe("来自丙");
});
