import { useEffect, useRef } from "react";
import { Compartment, EditorState, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import {
  StreamLanguage,
  syntaxHighlighting,
  type StreamParser,
} from "@codemirror/language";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { useTheme } from "../context/ThemeContext";
import {
  buildCodeEditorTheme,
  getCodeHighlightStyle,
  useCodeTheme,
  useCodeTypography,
  type CodeThemePreference,
} from "./codePreviewThemes";

export interface CodeLineRange {
  startLine: number;
  endLine: number;
}

export interface CodePreviewProps {
  path: string;
  value: string;
  highlightRange?: CodeLineRange | null;
  height?: string;
  /** Increment to open CodeMirror's built-in search bar programmatically. */
  searchTrigger?: number;
  /** Optional explicit code theme override; defaults to the saved preference. */
  codeTheme?: CodeThemePreference;
  borderless?: boolean;
  onSelectLines?: (location: string | null) => void;
}

interface SfcStreamState {
  region: "html" | "script" | "style";
  inOpenTag: null | "script" | "style";
  htmlState: unknown;
  scriptState: unknown;
  styleState: unknown;
}

function createHtmlSfcParser(
  htmlParser: StreamParser<unknown>,
  scriptParser: StreamParser<unknown>,
  styleParser: StreamParser<unknown>,
): StreamParser<SfcStreamState> {
  return {
    name: "vue-html-sfc",
    startState(indentUnit) {
      return {
        region: "html",
        inOpenTag: null,
        htmlState: htmlParser.startState
          ? htmlParser.startState(indentUnit)
          : null,
        scriptState: null,
        styleState: null,
      };
    },
    copyState(state) {
      return {
        region: state.region,
        inOpenTag: state.inOpenTag,
        htmlState:
          htmlParser.copyState && state.htmlState != null
            ? htmlParser.copyState(state.htmlState)
            : state.htmlState,
        scriptState:
          scriptParser.copyState && state.scriptState != null
            ? scriptParser.copyState(state.scriptState)
            : state.scriptState,
        styleState:
          styleParser.copyState && state.styleState != null
            ? styleParser.copyState(state.styleState)
            : state.styleState,
      };
    },
    token(stream, state) {
      if (state.region === "script") {
        if (stream.match(/^<\/script\b/i, false)) {
          state.region = "html";
          state.scriptState = null;
        } else {
          return scriptParser.token(stream, state.scriptState);
        }
      } else if (state.region === "style") {
        if (stream.match(/^<\/style\b/i, false)) {
          state.region = "html";
          state.styleState = null;
        } else {
          return styleParser.token(stream, state.styleState);
        }
      }

      if (state.inOpenTag === null) {
        if (stream.match(/^<script\b/i, false)) {
          state.inOpenTag = "script";
        } else if (stream.match(/^<style\b/i, false)) {
          state.inOpenTag = "style";
        }
      }

      const startPos = stream.pos;
      const tok = htmlParser.token(stream, state.htmlState);
      if (state.inOpenTag !== null && stream.pos > startPos) {
        const consumed = stream.string.slice(startPos, stream.pos);
        if (consumed.includes(">")) {
          const beforeClose = stream.string.slice(0, stream.pos);
          if (!/\/\s*>$/.test(beforeClose)) {
            if (state.inOpenTag === "script") {
              state.region = "script";
              state.scriptState = scriptParser.startState
                ? scriptParser.startState(2)
                : null;
            } else {
              state.region = "style";
              state.styleState = styleParser.startState
                ? styleParser.startState(2)
                : null;
            }
          }
          state.inOpenTag = null;
        }
      }
      return tok;
    },
  };
}

async function loadStreamParser(
  filePath: string,
): Promise<StreamParser<unknown> | null> {
  const name = (
    filePath.replace(/\\/g, "/").split("/").pop() || ""
  ).toLowerCase();
  if (name === "dockerfile" || name.startsWith("dockerfile.")) {
    return (await import("@codemirror/legacy-modes/mode/dockerfile"))
      .dockerFile;
  }
  if (name === "cmakelists.txt") {
    return (await import("@codemirror/legacy-modes/mode/cmake")).cmake;
  }
  if (name === ".env" || name.startsWith(".env.")) {
    return (await import("@codemirror/legacy-modes/mode/properties"))
      .properties;
  }
  const ext = name.includes(".") ? name.split(".").pop() || "" : "";
  switch (ext) {
    case "vue": {
      const [{ html }, { typescript }, { less }] = await Promise.all([
        import("@codemirror/legacy-modes/mode/xml"),
        import("@codemirror/legacy-modes/mode/javascript"),
        import("@codemirror/legacy-modes/mode/css"),
      ]);
      return createHtmlSfcParser(
        html,
        typescript,
        less,
      ) as StreamParser<unknown>;
    }
    case "html":
    case "htm": {
      const [{ html }, { javascript }, { css }] = await Promise.all([
        import("@codemirror/legacy-modes/mode/xml"),
        import("@codemirror/legacy-modes/mode/javascript"),
        import("@codemirror/legacy-modes/mode/css"),
      ]);
      return createHtmlSfcParser(
        html,
        javascript,
        css,
      ) as StreamParser<unknown>;
    }
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return (await import("@codemirror/legacy-modes/mode/javascript"))
        .typescript;
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return (await import("@codemirror/legacy-modes/mode/javascript"))
        .javascript;
    case "json":
    case "jsonl":
      return (await import("@codemirror/legacy-modes/mode/javascript")).json;
    case "py":
    case "pyi":
      return (await import("@codemirror/legacy-modes/mode/python")).python;
    case "java":
      return (await import("@codemirror/legacy-modes/mode/clike")).java;
    case "scala":
      return (await import("@codemirror/legacy-modes/mode/clike")).scala;
    case "c":
    case "h":
      return (await import("@codemirror/legacy-modes/mode/clike")).c;
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
      return (await import("@codemirror/legacy-modes/mode/clike")).cpp;
    case "cs":
      return (await import("@codemirror/legacy-modes/mode/clike")).csharp;
    case "kt":
    case "kts":
      return (await import("@codemirror/legacy-modes/mode/clike")).kotlin;
    case "groovy":
    case "gradle":
      return (await import("@codemirror/legacy-modes/mode/groovy")).groovy;
    case "go":
      return (await import("@codemirror/legacy-modes/mode/go")).go;
    case "rs":
      return (await import("@codemirror/legacy-modes/mode/rust")).rust;
    case "rb":
      return (await import("@codemirror/legacy-modes/mode/ruby")).ruby;
    case "swift":
      return (await import("@codemirror/legacy-modes/mode/swift")).swift;
    case "lua":
      return (await import("@codemirror/legacy-modes/mode/lua")).lua;
    case "pl":
    case "pm":
      return (await import("@codemirror/legacy-modes/mode/perl")).perl;
    case "proto":
      return (await import("@codemirror/legacy-modes/mode/protobuf")).protobuf;
    case "cmake":
      return (await import("@codemirror/legacy-modes/mode/cmake")).cmake;
    case "sql":
      return (await import("@codemirror/legacy-modes/mode/sql")).standardSQL;
    case "sh":
    case "bash":
    case "zsh":
      return (await import("@codemirror/legacy-modes/mode/shell")).shell;
    case "properties":
    case "ini":
    case "cfg":
    case "conf":
    case "env":
      return (await import("@codemirror/legacy-modes/mode/properties"))
        .properties;
    case "css":
      return (await import("@codemirror/legacy-modes/mode/css")).css;
    case "less":
      return (await import("@codemirror/legacy-modes/mode/css")).less;
    case "scss":
    case "sass":
      return (await import("@codemirror/legacy-modes/mode/css")).sCSS;
    case "xml":
    case "svg":
    case "pom":
      return (await import("@codemirror/legacy-modes/mode/xml")).xml;
    case "yaml":
    case "yml":
      return (await import("@codemirror/legacy-modes/mode/yaml")).yaml;
    case "toml":
      return (await import("@codemirror/legacy-modes/mode/toml")).toml;
    case "diff":
    case "patch":
      return (await import("@codemirror/legacy-modes/mode/diff")).diff;
    default:
      return null;
  }
}

function buildLineHighlightExtension(
  doc: EditorState["doc"],
  range?: CodeLineRange | null,
) {
  if (!range || range.startLine < 1 || doc.lines === 0) {
    return [];
  }
  const fromLine = Math.min(Math.max(1, range.startLine), doc.lines);
  const toLine = Math.min(Math.max(fromLine, range.endLine), doc.lines);
  const builder = new RangeSetBuilder<Decoration>();
  const deco = Decoration.line({ class: "cm-highlighted-line" });
  for (let ln = fromLine; ln <= toLine; ln += 1) {
    const lineInfo = doc.line(ln);
    builder.add(lineInfo.from, lineInfo.from, deco);
  }
  return EditorView.decorations.of(builder.finish());
}

export default function CodePreview({
  path,
  value,
  highlightRange = null,
  height = "100%",
  searchTrigger = 0,
  codeTheme,
  borderless = false,
  onSelectLines,
}: CodePreviewProps) {
  const { isDark } = useTheme();
  const selection = useRef({ path, onSelectLines });
  useEffect(() => {
    selection.current = { path, onSelectLines };
    onSelectLines?.(null);
    return () => onSelectLines?.(null);
  }, [path, value, onSelectLines]);
  const { typography } = useCodeTypography();
  const resolvedTheme = useCodeTheme(isDark, codeTheme);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const themeCompartmentRef = useRef(new Compartment());
  const highlightCompartmentRef = useRef(new Compartment());

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const langComp = langCompartmentRef.current;
    const themeComp = themeCompartmentRef.current;
    const hlComp = highlightCompartmentRef.current;

    const state = EditorState.create({
      doc: value,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        lineNumbers(),
        highlightSpecialChars(),
        drawSelection(),
        EditorView.updateListener.of((update) => {
          const { path, onSelectLines } = selection.current;
          if (!update.selectionSet || !onSelectLines) return;
          const { from, to, empty } = update.state.selection.main;
          if (empty) return onSelectLines(null);
          const first = update.state.doc.lineAt(from).number;
          const last = update.state.doc.lineAt(to - 1).number;
          onSelectLines(
            path + "#L" + first + (last === first ? "" : "-L" + last),
          );
        }),
        search({ top: true }),
        keymap.of(searchKeymap),
        langComp.of([]),
        themeComp.of([
          buildCodeEditorTheme(resolvedTheme, height, borderless, typography),
          syntaxHighlighting(getCodeHighlightStyle(resolvedTheme)),
        ]),
        hlComp.of([]),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Only mount once per host; doc/theme/language/highlight update via transactions & compartments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure([
        buildCodeEditorTheme(resolvedTheme, height, borderless, typography),
        syntaxHighlighting(getCodeHighlightStyle(resolvedTheme)),
      ]),
    });
  }, [resolvedTheme, height, borderless, typography]);

  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    if (!view) return;
    void loadStreamParser(path)
      .then((parser) => {
        if (cancelled || viewRef.current !== view) return;
        view.dispatch({
          effects: langCompartmentRef.current.reconfigure(
            parser ? StreamLanguage.define(parser) : [],
          ),
        });
      })
      .catch(() => {
        // Keep plain monospace display if a mode chunk fails to load.
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const ext = buildLineHighlightExtension(view.state.doc, highlightRange);
    const effects = [highlightCompartmentRef.current.reconfigure(ext)];
    if (
      highlightRange &&
      highlightRange.startLine >= 1 &&
      view.state.doc.lines > 0
    ) {
      const targetLine = Math.min(
        highlightRange.startLine,
        view.state.doc.lines,
      );
      const pos = view.state.doc.line(targetLine).from;
      view.dispatch({
        effects: [...effects, EditorView.scrollIntoView(pos, { y: "center" })],
      });
    } else {
      view.dispatch({ effects });
    }
  }, [highlightRange, value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !searchTrigger) return;
    openSearchPanel(view);
  }, [searchTrigger]);

  const fillStyle =
    height === "100%"
      ? {
          flex: 1,
          minHeight: 0,
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column" as const,
          overflow: "hidden" as const,
        }
      : undefined;

  return (
    <div
      ref={hostRef}
      data-testid="cm-code-preview"
      data-code-theme={resolvedTheme}
      style={fillStyle}
    />
  );
}
