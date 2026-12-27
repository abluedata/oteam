import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import styles from "../../../pages/Chat/index.module.less";
import { builtinPluginHost } from "../host";
import { DefaultToolRenderer } from "./DefaultToolRenderer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
  }),
}));

const base = {
  pluginId: "builtin",
  toolName: "read_file",
  displayName: "读取文件",
  status: "running" as const,
  isStreaming: true,
  host: builtinPluginHost,
  args: undefined,
  data: undefined,
};

describe("DefaultToolRenderer streaming chrome", () => {
  it("keeps failed file tools distinct from finished and cancelled calls", () => {
    const { rerender } = render(
      <DefaultToolRenderer
        {...base}
        status="error"
        output="permission check failed"
      />,
    );
    expect(screen.getByText("Failed")).toHaveAttribute("data-status", "error");
    expect(screen.queryByText("Done")).toBeNull();
    rerender(
      <DefaultToolRenderer {...base} status="cancelled" isStreaming={false} />,
    );
    expect(screen.getByText("Stopped")).toBeVisible();
    rerender(
      <DefaultToolRenderer
        {...base}
        status="done"
        output=""
        isStreaming={false}
      />,
    );
    expect(screen.getByText("Done")).toBeVisible();
  });

  it("places the breathing dots to the right of the tool name and keeps status on the right", () => {
    render(<DefaultToolRenderer {...base} />);

    const name = screen.getByText("读取文件");
    const status = screen.getByText("Running");
    const dots = name.nextElementSibling;

    expect(dots).toHaveClass(styles.inlineToolLiveDots);
    expect(dots?.querySelectorAll("span")).toHaveLength(3);
    expect(dots?.contains(status)).toBe(false);
    expect(status).toHaveClass(styles.inlineToolStatus);
    expect(
      name.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      dots &&
        dots.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows the tool being called instead of the deferred wrapper name", () => {
    render(
      <DefaultToolRenderer
        {...base}
        toolName="call_deferred_tool"
        displayName="按需调用"
        status="done"
        isStreaming={false}
        args={{ name: "read_file", arguments: { file_path: "notes.txt" } }}
        output="ok"
      />,
    );

    expect(screen.getByText("read_file")).toBeInTheDocument();
    expect(screen.queryByText("按需调用")).not.toBeInTheDocument();
  });

  it("keeps the wrapper label until the deferred target name arrives", () => {
    render(
      <DefaultToolRenderer
        {...base}
        toolName="call_deferred_tool"
        displayName="按需调用"
        args={{}}
      />,
    );

    expect(screen.getByText("按需调用")).toBeInTheDocument();
  });

  it("shows a stopped tool as stopped, without the running dots", () => {
    render(
      <DefaultToolRenderer {...base} status="cancelled" isStreaming={false} />,
    );

    expect(screen.getByText("Stopped")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
    expect(
      document.querySelector(`.${styles.inlineToolLiveDots}`),
    ).not.toBeInTheDocument();
  });

  it("keeps a completed status without the breathing dots", () => {
    render(
      <DefaultToolRenderer
        {...base}
        status="done"
        isStreaming={false}
        output="ok"
      />,
    );

    const name = screen.getByText("读取文件");
    const status = screen.getByText("Done");
    expect(name.nextElementSibling).toBe(status);
    expect(status).toHaveClass(styles.inlineToolStatus);
    expect(
      name.parentElement?.querySelector(`.${styles.inlineToolLiveDots}`),
    ).toBeNull();
  });
});

describe("DefaultToolRenderer details", () => {
  it.each(
    [undefined, "", {}, "{}", "{ \n }", [], "[]", "null", '""'].map((args) => ({
      args,
    })),
  )("keeps completed calls with empty arguments $args static", ({ args }) => {
    render(<DefaultToolRenderer {...base} args={args} output="" />);
    const row = screen.getByText("Done").parentElement;
    expect(row).toHaveAttribute("data-static", "true");
    expect(row).not.toHaveAttribute("aria-expanded");
    expect(row?.querySelector(`.${styles.inlineToolChevron}`)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.queryByText("[Media output]")).toBeNull();
    expect(screen.queryByText("{}")).toBeNull();
  });

  it("expands a formatted JSON result without empty arguments", () => {
    const result = { assignments: [{ title: "A" }] };
    render(
      <DefaultToolRenderer
        {...base}
        args={{}}
        output={JSON.stringify(result)}
      />,
    );
    const button = screen.getByRole("button");
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Result").nextElementSibling?.textContent).toBe(
      JSON.stringify(result, null, 2),
    );
    expect(screen.queryByText("Arguments")).toBeNull();
    expect(screen.queryByText("{}")).toBeNull();
  });

  it.each(["", "  \n "])(
    "shows only arguments for blank output %j",
    (output) => {
      render(
        <DefaultToolRenderer
          {...base}
          args={{ query: "auth" }}
          output={output}
        />,
      );
      fireEvent.click(screen.getByRole("button"));
      expect(
        screen.getByText("Arguments").nextElementSibling,
      ).toHaveTextContent('"query": "auth"');
      expect(screen.queryByText("Result")).toBeNull();
      expect(screen.queryByText("[Media output]")).toBeNull();
    },
  );

  it("uses a media label only when the inline preview is hidden", () => {
    const props = {
      ...base,
      args: {},
      output: JSON.stringify([
        { type: "image", source: { type: "base64", data: "YQ==" } },
      ]),
    };
    const { rerender } = render(
      <DefaultToolRenderer {...props} hideMediaPreview={false} />,
    );
    expect(screen.getByRole("img", { name: "image" })).toHaveAttribute(
      "src",
      "data:image/png;base64,YQ==",
    );
    expect(screen.getByText("Done").parentElement).toHaveAttribute(
      "data-static",
      "true",
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("[Media output]")).toBeNull();

    rerender(<DefaultToolRenderer {...props} hideMediaPreview />);
    expect(screen.queryByRole("img", { name: "image" })).toBeNull();
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("[Media output]")).toBeVisible();
    expect(screen.queryByText("Arguments")).toBeNull();
  });

  it("labels hidden files only when there is no accompanying text", () => {
    const props = { ...base, agentId: "agent", hideMediaPreview: true };
    const file = { type: "file", path: "notes.txt" };
    const { rerender } = render(
      <DefaultToolRenderer {...props} output={JSON.stringify([file])} />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("[Media output]")).toBeVisible();
    const output = JSON.stringify([file, { type: "text", text: "Saved" }]);
    rerender(<DefaultToolRenderer {...props} output={output} />);
    expect(screen.getByText("Saved")).toBeVisible();
    expect(screen.queryByText("[Media output]")).toBeNull();
  });

  it.each([["a"], "ls -la", '{"query":', false, 0].map((args) => ({ args })))(
    "enables running details only while arguments $args are available",
    ({ args }) => {
      const empty = <DefaultToolRenderer {...base} args={{}} />;
      const { rerender } = render(empty);
      const row = screen.getByText("Running").parentElement;
      expect(row).toHaveAttribute("data-static", "true");
      expect(row).toHaveAttribute("aria-busy", "true");
      expect(row?.querySelectorAll(`.${styles.thinkingDot}`)).toHaveLength(3);
      expect(screen.queryByRole("button")).toBeNull();
      rerender(<DefaultToolRenderer {...base} args={args} />);
      fireEvent.click(screen.getByRole("button"));
      expect(screen.getByText("Arguments")).toBeVisible();
      rerender(empty);
      expect(screen.queryByText("Arguments")).toBeNull();
    },
  );

  it("keeps ACP permission controls available after streaming", () => {
    const onAcpPermissionSelect = vi.fn();
    const props = {
      ...base,
      toolName: "acp_runner",
      output: "[permission_required] Read?\n- Allow once (id=yes)",
      onAcpPermissionSelect,
    };
    const { rerender } = render(<DefaultToolRenderer {...props} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    rerender(<DefaultToolRenderer {...props} isStreaming={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    expect(onAcpPermissionSelect).toHaveBeenCalledWith(
      expect.stringContaining('message="yes"'),
    );
  });
});

it.each([
  ["mcp__octop-agents__octop_bot_delegate", false, "未派出", "declined"],
  ["octop_bot_tell_task", true, "已受理", "accepted"],
  ["other_tool", false, "Done", "done"],
] as const)(
  "distinguishes call completion and dispatch for %s",
  (toolName, accepted, label, expected) => {
    render(
      <DefaultToolRenderer
        {...base}
        toolName={toolName}
        status="done"
        isStreaming={false}
        output={JSON.stringify({ accepted })}
      />,
    );
    expect(screen.getByText(label)).toHaveAttribute("data-status", expected);
  },
);
