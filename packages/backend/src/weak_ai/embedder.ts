import { onnxWeightsPresent, resolveRepoPath } from '../boot/preflight_rules.js';
import { env } from '../config/env.js';

/** The only embedding model. A second dimensionality is a bug. */
export const WEAK_AI_EMBEDDING_DIMS = 384;
export const WEAK_AI_ONNX_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

export type XenovaRuntimeEnv = {
  allowRemoteModels: boolean;
  localModelPath: string;
  backends: { onnx?: { wasm?: { numThreads?: number } } };
};

/**
 * Pin MiniLM to the vendored tree before pipeline() runs.
 * Never HuggingFace. Never a second model.
 */
export function configureXenovaEnv(xenovaEnv: XenovaRuntimeEnv, localModelPath: string): void {
  xenovaEnv.allowRemoteModels = false;
  xenovaEnv.localModelPath = localModelPath;
  xenovaEnv.backends.onnx ??= {};
  xenovaEnv.backends.onnx.wasm ??= {};
  xenovaEnv.backends.onnx.wasm.numThreads = 1;
}

export function embeddingVectorLiteral(values: number[]): string {
  if (values.length !== WEAK_AI_EMBEDDING_DIMS) {
    throw new Error(`embedding must be ${WEAK_AI_EMBEDDING_DIMS}-dim, got ${values.length}`);
  }
  if (values.some((n) => !Number.isFinite(n))) {
    throw new Error('embedding contains a non-finite value');
  }
  return `[${values.join(',')}]`;
}

export type FeatureExtractionPipe = (
  text: string,
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: ArrayLike<number> }>;

let pipePromise: Promise<FeatureExtractionPipe> | null = null;

/**
 * Lazy. Does not import @xenova/transformers until first call.
 * Refuses to start if the ONNX dir has no *.onnx weights.
 */
export async function getEmbedder(): Promise<FeatureExtractionPipe> {
  if (pipePromise) return pipePromise;
  pipePromise = (async () => {
    const localModelPath = resolveRepoPath(env.ONNX_MODEL_PATH);
    const present = onnxWeightsPresent(env.ONNX_MODEL_PATH);
    if (!present.ok) {
      throw new Error(present.reason);
    }
    const { env: xenovaEnv, pipeline } = await import('@xenova/transformers');
    configureXenovaEnv(xenovaEnv as XenovaRuntimeEnv, localModelPath);
    const pipe = await pipeline('feature-extraction', WEAK_AI_ONNX_MODEL_ID);
    return async (text, options) => {
      const output = await pipe(text, options);
      return { data: output.data as ArrayLike<number> };
    };
  })();
  return pipePromise.catch((err) => {
    pipePromise = null;
    throw err;
  });
}

export function resetEmbedderForTests(): void {
  pipePromise = null;
}
