import mammoth from "mammoth";
import { parse } from "node-html-parser";
import type { Block } from "./types.js";

function tableToMarkdown(tableEl: ReturnType<typeof parse>): string {
  const rows = tableEl.querySelectorAll("tr").map((tr) =>
    tr.querySelectorAll("td, th").map((cell) => cell.text.replace(/\s+/g, " ").trim()),
  );
  return rows.map((row) => `| ${row.join(" | ")} |`).join("\n");
}

export async function parseDocx(buffer: Buffer): Promise<Block[]> {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const root = parse(html);
  const blocks: Block[] = [];

  for (const node of root.childNodes) {
    if (!("tagName" in node) || !node.tagName) continue;
    const el = node as unknown as ReturnType<typeof parse>;
    if (el.tagName === "TABLE") {
      const markdown = tableToMarkdown(el);
      if (markdown.trim()) blocks.push({ text: markdown, isTable: true });
    } else {
      const text = el.text.replace(/\s+/g, " ").trim();
      if (text) blocks.push({ text, isTable: false });
    }
  }

  return blocks;
}
