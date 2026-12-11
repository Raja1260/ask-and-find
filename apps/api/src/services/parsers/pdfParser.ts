import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Block } from "./types.js";
import { linearizeTable } from "./tableFormat.js";

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

interface LineItem {
  x: number;
  str: string;
  width: number;
}

interface Line {
  y: number;
  items: LineItem[];
}

const LINE_TOLERANCE = 3;
// Minimum gap (in points) between two items on the same line before we consider them
// spatially distinct fields rather than words in running prose. Deliberately small and
// absolute (not content-length-relative) — see column clustering below for why a
// per-row relative threshold doesn't work for real tables.
const MIN_FIELD_GAP = 8;
// How close two items' x-starts must be, across different rows, to belong to the same
// learned column. Must sit comfortably between a column's own alignment jitter (e.g.
// centered header text vs. left-aligned data) and the gap between distinct columns.
const COLUMN_CLUSTER_GAP = 25;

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

// Detects "this line has multiple spatially distinct fields", not where to split them —
// actual column boundaries are learned later from the whole table, since a single row's
// gaps are unreliable (a long cell value leaves less trailing whitespace than a short one
// in the same column, so per-row gap thresholds merge or split inconsistently row to row).
function isColumnar(line: Line): boolean {
  for (let i = 1; i < line.items.length; i++) {
    const prev = line.items[i - 1];
    const gap = line.items[i].x - (prev.x + prev.width);
    if (gap > MIN_FIELD_GAP) return true;
  }
  return false;
}

// A single logical table row often wraps across multiple physical lines (a long header
// or cell value breaks onto 2-3 lines). Measured on a real document: gaps *within* a
// wrapped row cluster tightly (e.g. ~13.5pt), while gaps *between* distinct rows are
// consistently much larger (e.g. ~24.7pt) — a clear bimodal split. Finding the biggest
// jump in the sorted gap list separates the two groups without a fixed/guessed constant,
// and naturally degrades to "every line is its own row" when a table has no wrapping at
// all (gaps are uniform, so there's no meaningful jump to find).
function findRowBreakThreshold(gaps: number[]): number {
  if (gaps.length < 2) return -Infinity;
  const sorted = [...gaps].sort((a, b) => a - b);
  let maxJump = 0;
  let splitAt = -1;
  for (let i = 1; i < sorted.length; i++) {
    const jump = sorted[i] - sorted[i - 1];
    if (jump > maxJump) {
      maxJump = jump;
      splitAt = i;
    }
  }
  // Require the jump to be a meaningful fraction of the gap it jumps to, or there's no
  // real bimodal split — e.g. a simple table with uniform row spacing and no wrapping.
  if (splitAt === -1 || maxJump < sorted[splitAt] * 0.3) return -Infinity;
  return (sorted[splitAt - 1] + sorted[splitAt]) / 2;
}

// Learns column x-positions from every item across the whole candidate table (not
// per-row), then assigns each row's items to the nearest learned column. This is what
// makes columns line up consistently even when cell content length varies a lot. Lines
// that are a wrapped continuation of the previous logical row (see above) get merged
// into it instead of starting a new row.
function clusterColumns(tableLines: Line[]): string[][] {
  const allX = tableLines.flatMap((l) => l.items.map((it) => it.x)).sort((a, b) => a - b);

  const clusterStarts: number[] = [];
  for (const x of allX) {
    if (clusterStarts.length === 0 || x - clusterStarts[clusterStarts.length - 1] > COLUMN_CLUSTER_GAP) {
      clusterStarts.push(x);
    }
  }
  if (clusterStarts.length < 2) return [];

  const columnOf = (x: number): number => {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < clusterStarts.length; i++) {
      const dist = Math.abs(x - clusterStarts[i]);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  };

  const gaps: number[] = [];
  for (let i = 1; i < tableLines.length; i++) gaps.push(tableLines[i - 1].y - tableLines[i].y);
  const breakThreshold = findRowBreakThreshold(gaps);

  const rows: string[][] = [];
  tableLines.forEach((line, i) => {
    const lineRow = new Array<string>(clusterStarts.length).fill("");
    for (const item of line.items) {
      const col = columnOf(item.x);
      lineRow[col] = lineRow[col] ? `${lineRow[col]} ${item.str}`.trim() : item.str.trim();
    }
    const gapToPrev = i === 0 ? Infinity : gaps[i - 1];
    if (gapToPrev > breakThreshold || rows.length === 0) {
      rows.push(lineRow);
    } else {
      const last = rows[rows.length - 1];
      for (let c = 0; c < lineRow.length; c++) {
        if (lineRow[c]) last[c] = last[c] ? `${last[c]} ${lineRow[c]}` : lineRow[c];
      }
    }
  });
  return rows;
}

function linesToBlocks(lines: Line[], pageNumber: number): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    if (isColumnar(lines[i])) {
      let j = i + 1;
      while (j < lines.length && isColumnar(lines[j])) j++;

      if (j - i >= 2) {
        const rows = clusterColumns(lines.slice(i, j));
        if (rows.length >= 2) {
          blocks.push({ text: linearizeTable(rows), pageNumber, isTable: true });
          i = j;
          continue;
        }
      }
    }

    // Plain paragraph line(s): merge consecutive non-columnar lines together.
    const paragraphLines: string[] = [lines[i].items.map((it) => it.str).join(" ")];
    let j = i + 1;
    while (j < lines.length && !isColumnar(lines[j])) {
      paragraphLines.push(lines[j].items.map((it) => it.str).join(" "));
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
