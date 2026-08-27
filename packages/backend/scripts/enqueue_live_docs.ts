import { copyFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { enqueueGwenJob, closeGwenQueues, redisConnection } from '../src/queue/model_affinity.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts/fixtures');

async function enqueueOne(fileName: string): Promise<string> {
  const destDir = resolve(env.MEDIA_STORAGE_PATH);
  await mkdir(destDir, { recursive: true });
  const dest = join(destDir, `live_${Date.now()}_${fileName}`);
  await copyFile(join(fixtures, fileName), dest);
  const { jobId } = await enqueueGwenJob(
    'document_ocr',
    { imagePath: dest, source: 'pwa' as const },
    { jobId: randomUUID() },
  );
  return `${fileName}\t${jobId}\t${dest}`;
}

async function main(): Promise<void> {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    throw new Error('pass fixture file names');
  }
  for (const fileName of files) {
    console.log(await enqueueOne(basename(fileName)));
  }
  await closeGwenQueues();
  redisConnection.disconnect();
}

void main();
