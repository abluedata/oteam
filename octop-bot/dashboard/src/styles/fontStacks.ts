/**
 * Canonical UI & code font stacks shared across CSS tokens (`theme-vars.css`),
 * Ant Design theme tokens (`App.tsx`), CodeMirror (`codePreviewThemes.ts`),
 * and xterm.js canvas measurements (`TerminalView.tsx`).
 *
 * Keep in exact sync with `--fn-font-sans` and `--fn-font-mono` in
 * `./theme-vars.css` (enforced by `architectureBoundaries.test.ts`).
 */
export const FONT_STACK_SANS =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", "PingFang SC", "Noto Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif, "Apple Color Emoji", "Segoe UI Emoji"';

export const FONT_STACK_MONO =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, "Cascadia Mono", Consolas, "Liberation Mono", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", monospace';
