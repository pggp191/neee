/**
 * W8 golden-set inspect. Workflow: W8. Owner: Fastify display + offline Python eval.
 * Contract: GoldenSampleSchema / GoldenSetInspectSchema.
 *
 * The Gates page reads this. It never trains, never calls Ollama, and never
 * writes MODEL_PROMOTED. Promotion is scripts/eval_adapter.py only.
 */
import { existsSync, readFileSync } from 'node:fs';
import {
  GOLDEN_SET_MIN_SAMPLES,
  GOLDEN_SET_REQUIRED_KINDS,
  GoldenSampleSchema,
  GoldenSetInspectSchema,
  isGoldenFixtureSample,
  type GoldenSample,
  type GoldenSetInspect,
} from '@gwen/shared';

export function missingGoldenInspect(
  minCases: number = GOLDEN_SET_MIN_SAMPLES,
): GoldenSetInspect {
  return GoldenSetInspectSchema.parse({
    loaded: false,
    caseCount: 0,
    fixture: false,
    shapeReady: false,
    promoteReady: false,
    minCases,
    kinds: [],
    blockers: ['Golden set file is missing'],
    parseOk: false,
  });
}

export function inspectGoldenJsonl(
  text: string,
  minCases: number = GOLDEN_SET_MIN_SAMPLES,
): GoldenSetInspect {
  const errors: string[] = [];
  const samples: GoldenSample[] = [];

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? '';
    if (!line) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line) as unknown;
    } catch {
      errors.push(`line ${index + 1}: invalid JSON`);
      continue;
    }
    const parsed = GoldenSampleSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      errors.push(`line ${index + 1}: ${first?.message ?? 'invalid golden sample'}`);
      continue;
    }
    samples.push(parsed.data);
  }

  const kinds = [...new Set(samples.map((sample) => sample.kind))].sort();
  const fixture = samples.some((sample) => isGoldenFixtureSample(sample));
  const hasBillOfSupply = samples.some(
    (sample) => sample.expected.documentType?.value === 'BILL_OF_SUPPLY',
  );
  const missingKinds = GOLDEN_SET_REQUIRED_KINDS.filter((kind) => !kinds.includes(kind));

  const blockers: string[] = [];
  if (errors.length > 0) {
    blockers.push(...errors);
  }
  if (samples.length === 0 && errors.length === 0) {
    blockers.push('Golden set is empty');
  }
  if (fixture) {
    blockers.push('Contains fixture rows; cannot promote from scripts/fixtures');
  }
  if (samples.length > 0 && samples.length < minCases) {
    blockers.push(
      `${samples.length} cases is below GOLDEN_SET_MIN_SAMPLES=${minCases}`,
    );
  }
  if (missingKinds.length > 0) {
    blockers.push(`Missing required kinds: ${missingKinds.join(', ')}`);
  }
  if (samples.length > 0 && !hasBillOfSupply) {
    blockers.push('Missing a BILL_OF_SUPPLY case (must be read off the page, never inferred)');
  }

  const parseOk = errors.length === 0 && samples.length > 0;
  const kindsReady = missingKinds.length === 0 && hasBillOfSupply;
  const shapeReady = parseOk && kindsReady;
  const promoteReady =
    shapeReady && !fixture && samples.length >= minCases && blockers.length === 0;

  return GoldenSetInspectSchema.parse({
    loaded: true,
    caseCount: samples.length,
    fixture,
    shapeReady,
    promoteReady,
    minCases,
    kinds,
    blockers,
    parseOk,
  });
}

export function inspectGoldenSetFile(
  absPath: string,
  minCases: number = GOLDEN_SET_MIN_SAMPLES,
): GoldenSetInspect {
  if (!existsSync(absPath)) {
    return missingGoldenInspect(minCases);
  }
  return inspectGoldenJsonl(readFileSync(absPath, 'utf8'), minCases);
}
