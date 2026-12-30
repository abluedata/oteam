import type { TFunction } from "i18next";
import type { Spec } from "@json-render/core";

export const blockTypes = [
  "Heading",
  "Note",
  "Summary",
  "Records",
  "Source",
  "Events",
] as const;
export type BlockType = (typeof blockTypes)[number];
export interface BoardBlock {
  type: BlockType;
  text: string;
}
export interface BoardSpec {
  table: string;
  label: string;
  blocks: BoardBlock[];
}

export function defaultBoard(title: string, t: TFunction): BoardSpec {
  return {
    table: "contracts",
    label: t("workspaceApps.board.contract"),
    blocks: [
      { type: "Heading", text: title },
      { type: "Summary", text: t("workspaceApps.board.summary") },
      { type: "Records", text: t("workspaceApps.board.ledger") },
      { type: "Source", text: t("workspaceApps.board.source") },
      { type: "Events", text: t("workspaceApps.board.events") },
    ],
  };
}
const prefix = '<script type="application/json" id="oteam-board">';
export function boardHtml(board: BoardSpec): string {
  const spec = JSON.stringify(board, null, 2).replace(/</g, "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui}</style></head><body>${prefix}${spec}</script></body></html>`;
}
// Parse data without constructing an untrusted DOM. Only literal strings
// reach the registry, never app-supplied component props, refs or events.
export function readBoard(html: string): BoardSpec | null {
  const start = html.indexOf(prefix);
  const end = html.indexOf("</script>", start + prefix.length);
  if (start < 0 || end < 0) return null;
  try {
    const input = JSON.parse(html.slice(start + prefix.length, end));
    if (
      typeof input.table !== "string" ||
      !/^[a-z][a-z0-9_]{0,39}$/.test(input.table) ||
      ["source", "events"].includes(input.table) ||
      typeof input.label !== "string" ||
      !input.label.trim() ||
      input.label.length > 60 ||
      !Array.isArray(input.blocks) ||
      !input.blocks.length ||
      input.blocks.length > 20
    )
      return null;
    const blocks: BoardBlock[] = [];
    for (const block of input.blocks) {
      if (
        !blockTypes.includes(block.type) ||
        typeof block.text !== "string" ||
        block.text.length > 500
      )
        return null;
      blocks.push({ type: block.type, text: block.text });
    }
    return { table: input.table, label: input.label, blocks };
  } catch {
    return null;
  }
}

export function renderSpec(board: BoardSpec): Spec {
  // Keep an open record form mounted if an author reorders the surrounding
  // display blocks when publishing a new version of the same table.
  let records = 0;
  const keys = board.blocks.map((b, idx) =>
    b.type === "Records" ? "records" + records++ : "item" + idx,
  );
  const spec: Spec = {
    root: "root",
    elements: {
      root: {
        type: "Board",
        props: {},
        children: keys,
      },
    },
  };
  board.blocks.forEach(({ type, text }, i) => {
    spec.elements[keys[i]] = { type, props: { text } };
  });
  return spec;
}
