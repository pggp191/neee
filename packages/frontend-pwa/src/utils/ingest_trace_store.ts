const KEY = 'gwen.pwa.ingestTrace.v1';
const MAX_SEEDS = 20;

export type IngestTraceSeed = {
  jobId: string;
  fileName: string;
};

function parseSeeds(raw: string | null): IngestTraceSeed[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((row) => {
        if (!row || typeof row !== 'object') return null;
        const rec = row as Record<string, unknown>;
        const jobId = typeof rec.jobId === 'string' ? rec.jobId.trim() : '';
        const fileName = typeof rec.fileName === 'string' ? rec.fileName : 'document';
        if (!jobId) return null;
        return { jobId, fileName };
      })
      .filter((row): row is IngestTraceSeed => row !== null)
      .slice(-MAX_SEEDS);
  } catch {
    return [];
  }
}

export function readIngestTraceSeeds(): IngestTraceSeed[] {
  try {
    return parseSeeds(sessionStorage.getItem(KEY));
  } catch {
    return [];
  }
}

export function writeIngestTraceSeeds(seeds: IngestTraceSeed[]): void {
  const unique: IngestTraceSeed[] = [];
  const seen = new Set<string>();
  for (const seed of seeds) {
    if (seen.has(seed.jobId)) continue;
    seen.add(seed.jobId);
    unique.push(seed);
  }
  try {
    sessionStorage.setItem(KEY, JSON.stringify(unique.slice(-MAX_SEEDS)));
  } catch {
    /* private mode / quota */
  }
}

export function appendIngestTraceSeed(seed: IngestTraceSeed): void {
  const next = readIngestTraceSeeds().filter((row) => row.jobId !== seed.jobId);
  next.push(seed);
  writeIngestTraceSeeds(next);
}

export function removeIngestTraceSeed(jobId: string): void {
  writeIngestTraceSeeds(readIngestTraceSeeds().filter((row) => row.jobId !== jobId));
}

export function parseJobIdsFromSearch(params: URLSearchParams): IngestTraceSeed[] {
  const named = params.get('name')?.trim() || 'intake';
  const ids = [
    ...params.getAll('job'),
    ...(params.get('jobId')?.split(',') ?? []),
  ]
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  const unique = [...new Set(ids)];
  return unique.map((jobId) => ({ jobId, fileName: named }));
}
