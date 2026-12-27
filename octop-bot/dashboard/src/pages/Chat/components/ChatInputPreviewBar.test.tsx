import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ChatInputPreviewBar from "./ChatInputPreviewBar";

it("lets the user remove just the file that cannot be handed off", () => {
  const remove = vi.fn();
  render(
    <ChatInputPreviewBar
      attachments={["first.txt", "second.csv"].map((filename) => ({
        url: filename,
        filename,
        kind: "file",
      }))}
      uploading={false}
      selectedConnectors={[]}
      selectedKnowledgeBaseIds={[]}
      onRemoveAttachment={remove}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /second\.csv/ }));
  expect(remove).toHaveBeenCalledWith(1);
});
