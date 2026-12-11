import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Block } from "./types.js";

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

interface Line {
  y: number;
  items: { x: number; str: string; width: number }[];
}

const LINE_TOLERANCE = 3;
const COLUMN_GAP_THRESHOLD = 1.8; // multiple of average char width that counts as a "column gap"

function groupIntoLines(items: TextItem[]): Line[] {
  const lines: Line[] = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const y = item.transform[5];
    const x = item.transform[4];
    let line = lines.find((l) => Math.abs(l.y - y) <= LINE_TOLERANCE);
    if (!line) {
      line = { y, items: [] };
      lines.push(line);
    }
    line.items.push({ x, str: item.str, width: item.width });
  }
  lines.sort((a, b) => b.y - a.y);
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

function splitLineIntoColumns(line: Line): string[] {
  if (line.items.length === 0) return [];
  const avgCharWidth =
    line.items.reduce((sum, i) => sum + i.width / Math.max(i.str.length, 1), 0) / line.items.length;
  const gapThreshold = avgCharWidth * COLUMN_GAP_THRESHOLD * 4; // heuristic: ~4 chars worth of gap

  const columns: string[] = [];
  let current = line.items[0].str;
  let prevEnd = line.items[0].x + line.items[0].width;
  for (let i = 1; i < line.items.length; i++) {
    const item = line.items[i];
    const gap = item.x - prevEnd;
    if (gap > gapThreshold) {
      columns.push(current.trim());
      current = item.str;
    } else {
      current += item.str;
    }
    prevEnd = item.x + item.width;
  }
  columns.push(current.trim());
  return columns.filter((c) => c.length > 0);
}

function linesToBlocks(lines: Line[], pageNumber: number): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const columns = splitLineIntoColumns(lines[i]);
    if (columns.length >= 2) {
      // Collect a run of consecutive multi-column lines as a table.
      const tableRows: string[][] = [columns];
      let j = i + 1;
      while (j < lines.length) {
        const nextColumns = splitLineIntoColumns(lines[j]);
        if (nextColumns.length >= 2 && Math.abs(nextColumns.length - columns.length) <= 1) {
          tableRows.push(nextColumns);
          j++;
        } else {
          break;
        }
      }
      if (tableRows.length >= 2) {
        const markdown = tableRows.map((row) => `| ${row.join(" | ")} |`).join("\n");
        blocks.push({ text: markdown, pageNumber, isTable: true });
        i = j;
        continue;
      }
    }
    // Plain paragraph line(s): merge consecutive single-column lines together.
    const paragraphLines: string[] = [lines[i].items.map((it) => it.str).join("")];
    let j = i + 1;
    while (j < lines.length && splitLineIntoColumns(lines[j]).length < 2) {
      paragraphLines.push(lines[j].items.map((it) => it.str).join(""));
      j++;
    }
    const text = paragraphLines.join(" ").replace(/\s+/g, " ").trim();
    if (text) blocks.push({ text, pageNumber, isTable: false });
    i = j;
  }
  return blocks;
}

export async function parsePdf(buffer: Buffer): Promise<Block[]> {
  const doc = await getDocument({ data: new Uint8Array(buffer) }).promise;
  const blocks: Block[] = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const lines = groupIntoLines(content.items as TextItem[]);
    blocks.push(...linesToBlocks(lines, pageNum));
  }
  return blocks;
}
