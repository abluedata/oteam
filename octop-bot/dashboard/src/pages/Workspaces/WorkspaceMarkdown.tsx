import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Editor } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Image } from "@tiptap/extension-image";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { markdownSnapshot } from "./markdownSnapshot";
import markdown from "../../components/Markdown/index.module.less";
import styles from "./WorkspaceMarkdown.module.less";

interface Props {
  text: string;
  saving: boolean;
  onChange: (text: string) => void;
}

export default function WorkspaceMarkdown({ text, saving, onChange }: Props) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<Editor | null>(null);
  const latest = useRef({ text, onChange });
  const rendered = useRef(text);
  const serialize = useRef<() => string>(() => text);
  useLayoutEffect(() => {
    latest.current = { text, onChange };
  });
  const label = t("workspace.markdownDocument");
  useLayoutEffect(() => {
    if (!host.current) return;
    const editor = new Editor({
      element: host.current,
      content: latest.current.text,
      contentType: "markdown",
      extensions: [
        StarterKit.configure({
          trailingNode: false,
          underline: false,
          link: { openOnClick: false, autolink: false },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        TableKit,
        Image.configure({ inline: true }),
        Markdown,
      ],
      editorProps: {
        attributes: {
          class: markdown.markdownBody + " " + styles.document,
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": label,
        },
      },
    });
    instance.current = editor;
    rendered.current = latest.current.text;
    serialize.current = markdownSnapshot(editor, rendered.current);
    editor.on("update", () => {
      rendered.current = serialize.current();
      latest.current.onChange(rendered.current);
    });
    return () => {
      instance.current = null;
      editor.destroy();
    };
  }, [label]);
  useLayoutEffect(() => {
    const editor = instance.current;
    if (!editor || text === rendered.current) return;
    // Only external changes (discard/reload) replace the editor document.
    editor.commands.setContent(text, {
      contentType: "markdown",
      emitUpdate: false,
    });
    rendered.current = text;
    serialize.current = markdownSnapshot(editor, text);
  }, [text]);
  useLayoutEffect(() => {
    instance.current?.setEditable(!saving, false);
  }, [saving, label]);
  return <div ref={host} className={styles.host} />;
}
