import mammoth from "mammoth";
import { parse } from "node-html-parser";
import type { Block } from "./types.js";
import { linearizeTable } from "./tableFormat.js";

function extractTableRows(tableEl: ReturnType<typeof parse>): { rows: string[][]; hasReliableHeader: boolean } {
  const trs = tableEl.querySelectorAll("tr");
  const rows = trs.map((tr) => tr.querySelectorAll("td, th").map((cell) => cell.text.replace(/\s+/g, " ").trim()));
  const hasReliableHeader = trs[0]?.querySelectorAll("th").length > 0;
  return { rows, hasReliableHeader };
}

export async function parseDocx(buffer: Buffer): Promise<Block[]> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const root = parse(html);
  const blocks: Block[] = [];

  for (const node of root.childNodes) {
    if (!("tagName" in node) || !node.tagName) continue;
    const el = node as unknown as ReturnType<typeof parse>;
    if (el.tagName === "TABLE") {
      const { rows, hasReliableHeader } = extractTableRows(el);
      if (rows.length >= 2) blocks.push({ text: linearizeTable(rows, hasReliableHeader), isTable: true });
    } else {
      const text = el.text.replace(/\s+/g, " ").trim();
      if (text) blocks.push({ text, isTable: false });
    }
  }

  return blocks;
}
