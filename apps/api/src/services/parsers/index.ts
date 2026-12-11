import { parsePdf } from "./pdfParser.js";
import { parseDocx } from "./docxParser.js";
import { parseText } from "./textParser.js";
import type { Block } from "./types.js";

export type { Block };

export async function parseDocument(buffer: Buffer, mimeType: string): Promise<Block[]> {
  if (mimeType === "application/pdf") return parsePdf(buffer);
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return parseDocx(buffer);
  }
  if (mimeType === "text/plain") return parseText(buffer);
  throw new Error(`Unsupported file type: ${mimeType}`);
}
