import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import claude from "../../../assets/providers/claude.svg";
import gemini from "../../../assets/providers/gemini-color.png";
import openai from "../../../assets/providers/openai-blossom.svg";
import qwen from "../../../assets/acp/qwen.svg";
import deepseek from "../../../assets/providers/deepseek.png";
import custom from "../../../assets/providers/custom-provider.svg";
import ChatInputPreviewBar from "./ChatInputPreviewBar";
import UserMessageComposerTags from "./UserMessageComposerTags";

it.each([
  ["router/anthropic/claude-opus-4", claude],
  ["proxy/sonnet", claude],
  ["proxy/Gemini 4 Pro", gemini],
  ["gateway/openai/gpt-6.2-astra", openai],
  ["custom/o3-mini", openai],
  ["openai-compatible/qwen3.5", qwen],
  ["gateway/deepseek-chat", deepseek],
  ["local/not-a-gpt", custom],
])("matches %s in the composer and in message history", (model, file) => {
  const { container } = render(
    <>
      <ChatInputPreviewBar
        attachments={[]}
        uploading={false}
        selectedConnectors={[]}
        selectedKnowledgeBaseIds={[]}
        selectedModel={model}
        onModelChange={vi.fn()}
        onRemoveAttachment={vi.fn()}
      />
      <UserMessageComposerTags context={{ model }} />
    </>,
  );
  const logos = container.querySelectorAll("img");
  expect(logos).toHaveLength(2);
  for (const logo of logos) {
    expect(logo).toHaveAttribute("src", file);
    expect(logo.alt).toBe("");
  }
});
