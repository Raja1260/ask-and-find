import type { Block } from "./types.js";

export function parseText(buffer: Buffer): Block[] {
  const text = buffer.toString("utf8");
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0)
    .map((text) => ({ text, isTable: false }));
}
