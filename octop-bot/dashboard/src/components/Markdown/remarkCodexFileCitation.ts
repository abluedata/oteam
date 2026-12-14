interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

/** Convert Codex output directives without changing code examples or stored messages. */
export function remarkCodexFileCitation() {
  return function transform(node: MarkdownNode): void {
    if (
      !node.children ||
      ["code", "inlineCode", "link", "image"].includes(node.type)
    )
      return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text" || !child.value) {
        transform(child);
        return [child];
      }
      const parts: MarkdownNode[] = [];
      // Attribute values may contain spaces, braces or escaped quotes.
      const directive =
        /:codex-file-citation\{((?:[^{}"]|"(?:\\.|[^"\\])*")*)\}/g;
      let offset = 0;
      for (const match of child.value.matchAll(directive)) {
        const pathAttr = /(?:^|\s)path\s*=\s*("(?:\\.|[^"\\])*")(?=\s|$)/.exec(
          match[1],
        );
        if (!pathAttr) continue;
        let path: string;
        try {
          path = JSON.parse(pathAttr[1]) as string;
        } catch {
          continue;
        }
        if (
          !path ||
          /[\r\n]/.test(path) ||
          path.includes("\0") ||
          path.startsWith("//") ||
          (/^[a-z][a-z\d+.-]*:/i.test(path) &&
            !/^file:\/\//i.test(path) &&
            !/^[a-z]:[/\\]/i.test(path))
        )
          continue;
        parts.push({
          type: "text",
          value: child.value.slice(offset, match.index),
        });
        parts.push({
          type: "link",
          url: path,
          children: [
            {
              type: "text",
              value: path.replace(/\\/g, "/").split("/").pop() || path,
            },
          ],
        });
        offset = match.index! + match[0].length;
      }
      if (!offset) return [child];
      parts.push({ type: "text", value: child.value.slice(offset) });
      return parts;
    });
  };
}
