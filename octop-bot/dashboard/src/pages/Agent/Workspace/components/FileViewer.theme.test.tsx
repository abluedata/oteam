import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import FileViewer from "./FileViewer";

vi.mock("@/components/monaco", () => ({
  default: ({
    language,
    theme,
    options: { readOnly, ...options },
  }: {
    language: string;
    theme: string;
    options: { readOnly: boolean; [key: string]: unknown };
  }) => (
    <div data-testid="monaco" data-readonly={String(readOnly)}>
      {JSON.stringify({ language, theme, options })}
    </div>
  ),
}));

it("keeps the same source renderer and appearance when editing a preview", async () => {
  const props = {
    path: "example.ts",
    value: "const n = 1;",
    onChange: vi.fn(),
    sourceViewer: true,
  };
  const { rerender } = render(<FileViewer {...props} editMode={false} />);
  const preview = await screen.findByTestId("monaco");
  expect(preview).toHaveAttribute("data-readonly", "true");
  const appearance = preview.textContent;
  rerender(<FileViewer {...props} editMode />);
  expect(screen.getByTestId("monaco")).toBe(preview);
  expect(preview).toHaveAttribute("data-readonly", "false");
  expect(preview.textContent).toBe(appearance);
});

it.each([
  ["sample.vue", "html"],
  ["app.properties", "ini"],
  ["script.kts", "kotlin"],
  ["message.proto", "proto"],
  ["main.lua", "lua"],
  ["data.graphql", "graphql"],
  ["lesson.mdx", "mdx"],
])("selects the source language of %s", async (path, language) => {
  render(
    <FileViewer path={path} value="example" editMode onChange={vi.fn()} />,
  );
  expect(
    JSON.parse((await screen.findByTestId("monaco")).textContent!).language,
  ).toBe(language);
});
