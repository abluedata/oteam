import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Markdown from "./index";

describe("Codex file citations", () => {
  it.each([false, true])(
    "renders output references as links (streaming: %s)",
    (isStreaming) => {
      render(
        <Markdown
          isStreaming={isStreaming}
          content={
            '报告：\n\n:codex-file-citation{path="/repo/output/采购 报告.pdf"\npurpose="output"}'
          }
        />,
      );
      expect(
        screen.getByRole("link", { name: "采购 报告.pdf" }),
      ).toHaveAttribute("href", encodeURI("/repo/output/采购 报告.pdf"));
      expect(screen.queryByText(/codex-file-citation/)).not.toBeInTheDocument();
    },
  );

  it("keeps code examples, incomplete references and unsafe schemes literal", () => {
    render(
      <Markdown
        content={[
          '` :codex-file-citation{path="/repo/example.pdf"}`',
          '```text\n:codex-file-citation{path="/repo/example2.pdf"}\n```',
          ':codex-file-citation{path="/repo/unfinished.pdf"',
          ':codex-file-citation{path="javascript:alert(1)"}',
        ].join("\n\n")}
      />,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
