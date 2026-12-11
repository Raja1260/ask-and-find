import { ingestDocumentVersion } from "../services/ingestionService.js";

const CONCURRENCY = 2;
const pending: string[] = [];
let active = 0;

function runNext() {
  if (active >= CONCURRENCY || pending.length === 0) return;
  const documentVersionId = pending.shift()!;
  active++;
  ingestDocumentVersion(documentVersionId)
    .catch((err) => console.error(`Ingestion failed for version ${documentVersionId}:`, err))
    .finally(() => {
      active--;
      runNext();
    });
  runNext();
}

export const ingestQueue = {
  add(documentVersionId: string) {
    pending.push(documentVersionId);
    runNext();
  },
};
