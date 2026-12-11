import type { Block } from "./parsers/types.js";

export interface ChunkDraft {
  text: string;
  isTable: boolean;
  pageNumber?: number;
}

const MAX_CHUNK_CHARS = 1200;
const OVERLAP_CHARS = 150;

function splitLargeTable(block: Block): ChunkDraft[] {
  const rows = block.text.split("\n");
  const header = rows[0];
  const chunks: ChunkDraft[] = [];
  let current = header;
  for (const row of rows.slice(1)) {
    if (current.length + row.length + 1 > MAX_CHUNK_CHARS) {
      chunks.push({ text: current, isTable: true, pageNumber: block.pageNumber });
      current = `${header}\n${row}`;
    } else {
      current += `\n${row}`;
    }
  }
  if (current !== header) chunks.push({ text: current, isTable: true, pageNumber: block.pageNumber });
  return chunks;
}

export function chunkBlocks(blocks: Block[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let buffer = "";
  let bufferPage: number | undefined;

  const flush = () => {
    if (buffer.trim()) chunks.push({ text: buffer.trim(), isTable: false, pageNumber: bufferPage });
    buffer = "";
  };

  for (const block of blocks) {
    if (block.isTable) {
      flush();
      if (block.text.length <= MAX_CHUNK_CHARS) {
        chunks.push({ text: block.text, isTable: true, pageNumber: block.pageNumber });
      } else {
        chunks.push(...splitLargeTable(block));
      }
      continue;
    }

    if (buffer.length + block.text.length + 1 > MAX_CHUNK_CHARS) {
      const prevChunk = chunks[chunks.length - 1];
      flush();
      bufferPage = block.pageNumber;
      if (prevChunk && !prevChunk.isTable) {
        buffer = `${prevChunk.text.slice(-OVERLAP_CHARS)} `;
      }
    }
    if (!buffer) bufferPage = block.pageNumber;
    buffer += (buffer ? " " : "") + block.text;
  }
  flush();

  return chunks;
}
