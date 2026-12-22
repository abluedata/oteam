import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";

// A text edit should not rewrite table padding, emphasis markers or list bullets.
function replaceText(before: Node, after: Node, source: string): string | null {
  if (before.eq(after)) return source;
  if (!before.sameMarkup(after) || before.childCount !== after.childCount)
    return null;
  if (before.isText) {
    const old = before.text!;
    const start = source.indexOf(old);
    if (
      start < 0 ||
      source.lastIndexOf(old) !== start ||
      /[\n|*_\x60[\]<>~\\]/.test(after.text!)
    )
      return null;
    return (
      source.slice(0, start) + after.text + source.slice(start + old.length)
    );
  }
  for (let i = 0; i < before.childCount; i++) {
    const updated = replaceText(before.child(i), after.child(i), source);
    if (updated === null) return null;
    source = updated;
  }
  return source;
}

export function markdownSnapshot(editor: Editor, original: string) {
  const initial = editor.state.doc;
  const normalized = original.replace(/\r\n/g, "\n");
  const manager = editor.markdown!;
  const blocks = manager.instance
    .lexer(normalized)
    .filter((token) => token.type !== "space" && token.type !== "def");
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const trailing = normalized.match(/\n+$/)?.[0] ?? "";
  // ProseMirror keeps unchanged nodes by reference, even when a paragraph
  // is inserted before them. Only keep raw slices when block counts align.
  const rawByNode = new Map<Node, string>();
  let cursor = 0;
  const slices = blocks.map(({ raw }, i) => {
    const value = raw.replace(/\n+$/, "");
    const offset = normalized.indexOf(value, cursor);
    const separator = normalized.slice(cursor, offset);
    cursor = offset + value.length;
    if (initial.childCount === blocks.length)
      rawByNode.set(initial.child(i), value);
    return { value, separator, offset };
  });
  const aligned =
    blocks.length === initial.childCount &&
    slices.every((block) => block.offset >= 0);
  const tail = normalized.slice(cursor);
  const render = (node: Node) =>
    manager.serialize({ type: "doc", content: [node.toJSON()] });
  return () => {
    const doc = editor.state.doc;
    if (doc.eq(initial)) return original;
    if (
      doc.childCount === 1 &&
      doc.firstChild?.type.name === "paragraph" &&
      !doc.firstChild.content.size
    )
      return "";
    if (!aligned) {
      const result = editor.getMarkdown();
      return result
        ? (result.replace(/\n+$/, "") + trailing).replace(/\n/g, eol)
        : "";
    }
    if (doc.childCount !== initial.childCount) {
      const parts: string[] = [];
      doc.forEach((node) => parts.push(rawByNode.get(node) ?? render(node)));
      return (slices[0].separator + parts.join("\n\n") + tail).replace(
        /\n/g,
        eol,
      );
    }
    const parts = slices.map(({ separator, value }, i) => {
      const after = doc.child(i);
      let updated = replaceText(initial.child(i), after, value);
      if (updated !== null && updated !== value) {
        // A match inside a link target or table separator is not an edit of
        // the visible text. Fall back to rendering just this block.
        const parsed = manager.parse(updated);
        if (
          parsed.content?.length !== 1 ||
          !editor.schema.nodeFromJSON(parsed.content[0]).eq(after)
        )
          updated = null;
      }
      return separator + (updated ?? render(after));
    });
    return (parts.join("") + tail).replace(/\n/g, eol);
  };
}
