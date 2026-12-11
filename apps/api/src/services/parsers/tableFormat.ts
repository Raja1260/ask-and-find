// Markdown pipe-tables are correct for the LLM to read but embed poorly against natural-
// language questions (measured: a "key: value" rendering of the same row scored notably
// higher similarity than its pipe-table equivalent against a question about that row).
// Each output line is self-contained with its own labels, so a line never needs its header
// repeated when a large table gets split across chunks.
//
// `hasReliableHeader` must be false whenever the caller can't be sure rows[0] is a real
// header (PDF: a header that wraps across multiple physical lines can be dropped or
// merged unpredictably into a data row — see CLAUDE.md). Treating an actual data row as
// the header silently (a) drops that row's own facts from the output entirely and (b)
// mislabels every other row with its values (observed: a severity-level table ended up
// with rows literally labeled "SEV-1: SEV-2"), which caused a real wrong answer. Generic
// column numbers are less pretty but never wrong, and no row's data is ever dropped.
// docx tables get real labels (`hasReliableHeader: true`) because mammoth's <tr>/<th>
// structure makes rows[0] reliably the real header — no physical-wrapping ambiguity.
export function linearizeTable(rows: string[][], hasReliableHeader = false): string {
  if (!hasReliableHeader) {
    return rows.map((row) => row.map((cell, i) => `Column ${i + 1}: ${cell}`).join("; ")).join("\n");
  }
  const [header, ...dataRows] = rows;
  return dataRows
    .map((row) => row.map((cell, i) => `${header[i] || `Column ${i + 1}`}: ${cell}`).join("; "))
    .join("\n");
}
