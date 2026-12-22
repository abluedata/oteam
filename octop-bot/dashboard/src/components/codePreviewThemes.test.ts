import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  buildMonacoTheme,
  saveCodeTypography,
  useCodeTypography,
  saveCodeThemePreference,
  useCodeTheme,
} from "./codePreviewThemes";

afterEach(() => saveCodeThemePreference("auto"));

it("updates both views on appearance and preference changes", () => {
  const { result, rerender } = renderHook((dark) => useCodeTheme(dark), {
    initialProps: false,
  });
  expect(result.current).toBe("one-light");
  rerender(true);
  expect(result.current).toBe("one-dark");
  act(() => saveCodeThemePreference("github-light"));
  expect(result.current).toBe("github-light");
  expect(buildMonacoTheme(result.current).base).toBe("vs");
  act(() => saveCodeThemePreference("auto"));
  expect(buildMonacoTheme(result.current).base).toBe("vs-dark");
});

it("applies type settings live and restores them after reopening", () => {
  const first = renderHook(useCodeTypography);
  act(() => saveCodeTypography(18, 1.8));
  expect(first.result.current.typography).toMatchObject({
    fontSize: 18,
    lineHeight: 32,
  });
  first.unmount();
  const next = renderHook(useCodeTypography);
  expect(next.result.current.typography).toMatchObject({
    fontSize: 18,
    lineHeight: 32,
  });
  act(() => saveCodeTypography(13, 1.6));
  expect(next.result.current.typography).toMatchObject({
    fontSize: 13,
    lineHeight: 21,
  });
});

it.each(["one-light", "one-dark", "github-light", "github-dark"] as const)(
  "distinguishes the current line, annotations and config keys in %s",
  (id) => {
    const { colors, rules } = buildMonacoTheme(id);
    expect(colors["editor.lineHighlightBackground"]).toMatch(/^#[0-9a-f]{8}$/i);
    expect(colors["editorLineNumber.activeForeground"]).not.toEqual(
      colors["editor.foreground"],
    );
    for (const token of ["annotation", "key", "string.key.json"]) {
      const rule = rules.find((item) => item.token === token);
      expect(rule?.foreground).toMatch(/^#[0-9a-f]{6}$/i);
      expect(rule?.foreground).not.toEqual(colors["editor.foreground"]);
    }
  },
);
