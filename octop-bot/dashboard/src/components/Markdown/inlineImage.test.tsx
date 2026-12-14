import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import Markdown from "./index";

it("preserves inline raster image previews from session transcripts while blocking data links", () => {
  const uri = "data:image/png;base64,aGVsbG8=";
  render(
    <Markdown
      content={`![shot](${uri})\n\n![svg](data:image/svg+xml;base64,aGVsbG8=)\n\n[unsafe](data:text/html;base64,aGVsbG8=)`}
    />,
  );
  expect(screen.getByAltText("shot")).toHaveAttribute("src", uri);
  expect(screen.queryByAltText("svg")).not.toBeInTheDocument();
  expect(screen.getByText("unsafe").closest("a")).not.toHaveAttribute(
    "href",
    expect.stringContaining("data:"),
  );
});
