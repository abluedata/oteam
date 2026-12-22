import { useMemo, useSyncExternalStore } from "react";
import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { FONT_STACK_MONO } from "../styles/fontStacks";
import { tags } from "@lezer/highlight";

export type CodeThemePreference =
  | "auto"
  | "one-light"
  | "github-light"
  | "one-dark"
  | "github-dark";

export type ResolvedCodeTheme =
  | "one-light"
  | "github-light"
  | "one-dark"
  | "github-dark";

const CODE_THEME_STORAGE_KEY = "octop:code-preview-theme";

export const CODE_THEME_OPTIONS: Array<{
  value: CodeThemePreference;
  label: string;
}> = [
  { value: "auto", label: "主题：跟随外观" },
  { value: "one-light", label: "主题：One Light" },
  { value: "github-light", label: "主题：GitHub Light" },
  { value: "one-dark", label: "主题：One Dark" },
  { value: "github-dark", label: "主题：GitHub Dark" },
];

export function loadCodeThemePreference(): CodeThemePreference {
  try {
    const raw = localStorage.getItem(CODE_THEME_STORAGE_KEY);
    if (
      raw === "auto" ||
      raw === "one-light" ||
      raw === "github-light" ||
      raw === "one-dark" ||
      raw === "github-dark"
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return "auto";
}

export function saveCodeThemePreference(pref: CodeThemePreference): void {
  try {
    localStorage.setItem(CODE_THEME_STORAGE_KEY, pref);
    window.dispatchEvent(new Event(CODE_THEME_STORAGE_KEY));
  } catch {
    // ignore
  }
}

function subscribeCodeTheme(update: () => void) {
  window.addEventListener(CODE_THEME_STORAGE_KEY, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(CODE_THEME_STORAGE_KEY, update);
    window.removeEventListener("storage", update);
  };
}

export function useCodeTheme(isDark: boolean, override?: CodeThemePreference) {
  const saved = useCodeThemePreference();
  return resolveCodeTheme(override ?? saved, isDark);
}

export function resolveCodeTheme(
  pref: CodeThemePreference,
  appIsDark: boolean,
): ResolvedCodeTheme {
  if (pref === "auto") {
    return appIsDark ? "one-dark" : "one-light";
  }
  return pref;
}

export function useCodeThemePreference() {
  return useSyncExternalStore(subscribeCodeTheme, loadCodeThemePreference);
}

const sizeKey = "octop:code-font-size";
const spacingKey = "octop:code-line-spacing";
export const fontSizes = [11, 12, 13, 14, 15, 16, 18, 20, 22, 24];
export const spacings = [1.4, 1.6, 1.8, 2];

function readNumber(key: string, allowed: number[], fallback: number) {
  try {
    const n = Number(localStorage.getItem(key));
    return allowed.includes(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

export function saveCodeTypography(fontSize: number, spacing: number) {
  try {
    localStorage.setItem(sizeKey, String(fontSize));
    localStorage.setItem(spacingKey, String(spacing));
    window.dispatchEvent(new Event(CODE_THEME_STORAGE_KEY));
  } catch {
    return;
  }
}

export function useCodeTypography() {
  const fontSize = useSyncExternalStore(subscribeCodeTheme, () =>
    readNumber(sizeKey, fontSizes, 13),
  );
  const spacing = useSyncExternalStore(subscribeCodeTheme, () =>
    readNumber(spacingKey, spacings, 1.6),
  );
  const typography = useMemo(
    () => ({
      fontFamily: FONT_STACK_MONO,
      fontSize,
      lineHeight: Math.round(fontSize * spacing),
    }),
    [fontSize, spacing],
  );
  return { typography, spacing };
}

const defaultTypography = {
  fontFamily: FONT_STACK_MONO,
  fontSize: 13,
  lineHeight: 21,
};

interface PaletteSpec {
  dark: boolean;
  bg: string;
  fg: string;
  gutterBg: string;
  gutterFg: string;
  gutterBorder: string;
  border: string;
  selectionBg: string;
  highlightLineBg: string;
  highlightLineBar: string;
  panelBg: string;
  keyword: string;
  operator: string;
  string: string;
  regexp: string;
  number: string;
  comment: string;
  fn: string;
  builtin: string;
  specialVar: string;
  variable: string;
  type: string;
  tag: string;
  attr: string;
  property: string;
  meta: string;
  punctuation: string;
  inserted: string;
  deleted: string;
  invalid: string;
}

export const PALETTES: Record<ResolvedCodeTheme, PaletteSpec> = {
  "one-light": {
    dark: false,
    bg: "#f7f9fc",
    fg: "#24292f",
    gutterBg: "#eef2f7",
    gutterFg: "#7b8494",
    gutterBorder: "#e2e8f0",
    border: "#dfe4ec",
    selectionBg: "#3b82f638",
    highlightLineBg: "rgba(79, 70, 229, 0.11)",
    highlightLineBar: "#4f46e5",
    panelBg: "#eef2f7",
    keyword: "#a626a4",
    operator: "#0184bc",
    string: "#50a14f",
    regexp: "#0184bc",
    number: "#986801",
    comment: "#8c959f",
    fn: "#4078f2",
    builtin: "#0184bc",
    specialVar: "#e45649",
    variable: "#24292f",
    type: "#c18401",
    tag: "#e45649",
    attr: "#986801",
    property: "#0f766e",
    meta: "#6f42c1",
    punctuation: "#57606a",
    inserted: "#15803d",
    deleted: "#b91c1c",
    invalid: "#dc2626",
  },
  "github-light": {
    dark: false,
    bg: "#f8fafc",
    fg: "#1f2328",
    gutterBg: "#f1f5f9",
    gutterFg: "#6e7781",
    gutterBorder: "#e2e8f0",
    border: "#d0d7de",
    selectionBg: "#0969da33",
    highlightLineBg: "rgba(9, 105, 218, 0.10)",
    highlightLineBar: "#0969da",
    panelBg: "#f1f5f9",
    keyword: "#cf222e",
    operator: "#0550ae",
    string: "#0a3069",
    regexp: "#116329",
    number: "#0550ae",
    comment: "#6e7781",
    fn: "#8250df",
    builtin: "#0550ae",
    specialVar: "#953800",
    variable: "#1f2328",
    type: "#953800",
    tag: "#116329",
    attr: "#0550ae",
    property: "#0550ae",
    meta: "#8250df",
    punctuation: "#57606a",
    inserted: "#116329",
    deleted: "#cf222e",
    invalid: "#cf222e",
  },
  "one-dark": {
    dark: true,
    bg: "#282c34",
    fg: "#abb2bf",
    gutterBg: "#21252b",
    gutterFg: "#636d83",
    gutterBorder: "#181a1f",
    border: "#181a1f",
    selectionBg: "#61afef42",
    highlightLineBg: "rgba(129, 140, 248, 0.18)",
    highlightLineBar: "#818cf8",
    panelBg: "#21252b",
    keyword: "#c678dd",
    operator: "#56b6c2",
    string: "#98c379",
    regexp: "#56b6c2",
    number: "#d19a66",
    comment: "#7f848e",
    fn: "#61afef",
    builtin: "#56b6c2",
    specialVar: "#e06c75",
    variable: "#abb2bf",
    type: "#e5c07b",
    tag: "#e06c75",
    attr: "#d19a66",
    property: "#e06c75",
    meta: "#c678dd",
    punctuation: "#9da5b4",
    inserted: "#98c379",
    deleted: "#e06c75",
    invalid: "#f87171",
  },
  "github-dark": {
    dark: true,
    bg: "#0d1117",
    fg: "#e6edf3",
    gutterBg: "#161b22",
    gutterFg: "#7d8590",
    gutterBorder: "#21262d",
    border: "#30363d",
    selectionBg: "#388bfd4d",
    highlightLineBg: "rgba(56, 139, 253, 0.16)",
    highlightLineBar: "#58a6ff",
    panelBg: "#161b22",
    keyword: "#ff7b72",
    operator: "#79c0ff",
    string: "#a5d6ff",
    regexp: "#7ee787",
    number: "#79c0ff",
    comment: "#8b949e",
    fn: "#d2a8ff",
    builtin: "#79c0ff",
    specialVar: "#ffa657",
    variable: "#e6edf3",
    type: "#ffa657",
    tag: "#7ee787",
    attr: "#79c0ff",
    property: "#79c0ff",
    meta: "#d2a8ff",
    punctuation: "#8b949e",
    inserted: "#3fb950",
    deleted: "#f85149",
    invalid: "#f85149",
  },
};

function makeHighlightStyle(p: PaletteSpec): HighlightStyle {
  return HighlightStyle.define([
    {
      tag: [
        tags.keyword,
        tags.controlKeyword,
        tags.operatorKeyword,
        tags.moduleKeyword,
        tags.modifier,
      ],
      color: p.keyword,
      fontWeight: "600",
    },
    {
      tag: [
        tags.operator,
        tags.compareOperator,
        tags.arithmeticOperator,
        tags.logicOperator,
      ],
      color: p.operator,
    },
    {
      tag: [tags.string, tags.special(tags.string), tags.escape],
      color: p.string,
    },
    { tag: tags.regexp, color: p.regexp },
    {
      tag: [
        tags.number,
        tags.integer,
        tags.float,
        tags.bool,
        tags.null,
        tags.atom,
      ],
      color: p.number,
    },
    {
      tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
      color: p.comment,
      fontStyle: "italic",
    },
    {
      tag: [
        tags.function(tags.variableName),
        tags.definition(tags.variableName),
      ],
      color: p.fn,
    },
    { tag: tags.standard(tags.variableName), color: p.builtin },
    { tag: tags.special(tags.variableName), color: p.specialVar },
    { tag: tags.variableName, color: p.variable },
    { tag: [tags.typeName, tags.className, tags.namespace], color: p.type },
    { tag: tags.tagName, color: p.tag },
    { tag: tags.attributeName, color: p.attr },
    {
      tag: [tags.propertyName, tags.definition(tags.propertyName)],
      color: p.property,
    },
    {
      tag: [tags.meta, tags.annotation, tags.processingInstruction],
      color: p.meta,
    },
    {
      tag: [
        tags.punctuation,
        tags.separator,
        tags.bracket,
        tags.angleBracket,
        tags.squareBracket,
        tags.paren,
        tags.brace,
      ],
      color: p.punctuation,
    },
    { tag: tags.heading, color: p.fn, fontWeight: "700" },
    { tag: tags.strong, fontWeight: "700" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: [tags.link, tags.url], color: p.fn, textDecoration: "underline" },
    { tag: [tags.monospace, tags.quote], color: p.string },
    { tag: tags.inserted, color: p.inserted },
    { tag: tags.deleted, color: p.deleted },
    { tag: tags.invalid, color: p.invalid },
  ]);
}

const HIGHLIGHT_CACHE: Partial<Record<ResolvedCodeTheme, HighlightStyle>> = {};

export function getCodeHighlightStyle(
  themeId: ResolvedCodeTheme,
): HighlightStyle {
  let cached = HIGHLIGHT_CACHE[themeId];
  if (!cached) {
    cached = makeHighlightStyle(PALETTES[themeId]);
    HIGHLIGHT_CACHE[themeId] = cached;
  }
  return cached;
}

export function buildCodeEditorTheme(
  themeId: ResolvedCodeTheme,
  height: string,
  borderless = false,
  codeTypography = defaultTypography,
) {
  const p = PALETTES[themeId];
  const isFill = height === "100%";
  return EditorView.theme(
    {
      "&": {
        height,
        minHeight: isFill ? "0" : "360px",
        fontSize: codeTypography.fontSize + "px",
        lineHeight: codeTypography.lineHeight + "px",
        backgroundColor: p.bg,
        color: p.fg,
        border: borderless || isFill ? "none" : `1px solid ${p.border}`,
        borderRadius: borderless || isFill ? "0" : "10px",
        overflow: "hidden",
      },
      "&.cm-focused": {
        outline: "none",
      },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: FONT_STACK_MONO,
      },
      ".cm-content": {
        padding: "10px 0",
        caretColor: p.fg,
      },
      ".cm-line": {
        padding: "0 16px 0 12px",
      },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        {
          backgroundColor: `${p.selectionBg} !important`,
        },
      ".cm-gutters": {
        backgroundColor: p.gutterBg,
        color: p.gutterFg,
        borderRight: `1px solid ${p.gutterBorder}`,
        userSelect: "none",
      },
      ".cm-lineNumbers .cm-gutterElement": {
        padding: "0 10px 0 12px",
        minWidth: "44px",
      },
      ".cm-highlighted-line": {
        backgroundColor: p.highlightLineBg,
        boxShadow: `inset 3px 0 0 ${p.highlightLineBar}`,
      },
      ".cm-panels": {
        backgroundColor: p.panelBg,
        color: p.fg,
        borderBottom: `1px solid ${p.gutterBorder}`,
      },
      ".cm-search": {
        fontSize: "12px",
        padding: "6px 10px",
      },
      ".cm-search input, .cm-search button": {
        borderRadius: "6px",
        fontSize: "12px",
      },
    },
    { dark: p.dark },
  );
}

// Monaco themes are global. Register both appearances before the first render
// so switching the app theme does not require remounting an active editor.
export function buildMonacoTheme(
  id: ResolvedCodeTheme,
): import("monaco-editor").editor.IStandaloneThemeData {
  const p = PALETTES[id];
  return {
    base: p.dark ? "vs-dark" : "vs",
    inherit: true,
    colors: {
      "editor.background": p.bg,
      "editor.foreground": p.fg,
      "editorGutter.background": p.gutterBg,
      "editorLineNumber.foreground": p.gutterFg,
      "editorLineNumber.activeForeground": p.highlightLineBar,
      "editor.lineHighlightBackground":
        p.highlightLineBar + (p.dark ? "20" : "10"),
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": p.selectionBg,
      "editorCursor.foreground": p.fg,
    },
    rules: [
      { token: "", foreground: p.fg },
      { token: "keyword", foreground: p.keyword, fontStyle: "bold" },
      { token: "comment", foreground: p.comment, fontStyle: "italic" },
      { token: "string", foreground: p.string },
      { token: "string.key", foreground: p.property },
      { token: "string.key.json", foreground: p.property },
      { token: "string.value.json", foreground: p.string },
      { token: "annotation", foreground: p.meta },
      { token: "key", foreground: p.property },
      { token: "number", foreground: p.number },
      { token: "regexp", foreground: p.regexp },
      { token: "operator", foreground: p.operator },
      { token: "delimiter", foreground: p.punctuation },
      { token: "identifier", foreground: p.variable },
      { token: "type", foreground: p.type },
      { token: "tag", foreground: p.tag },
      { token: "attribute.name", foreground: p.attr },
      { token: "attribute.value", foreground: p.string },
      { token: "metatag", foreground: p.meta },
    ],
  };
}
