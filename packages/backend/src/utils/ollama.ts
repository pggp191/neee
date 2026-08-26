import { env } from '../config/env.js';

export async function ollamaGenerate(input: {
  model: string;
  prompt: string;
  system?: string;
  images?: string[];
  format?: 'json';
  temperature?: number;
}): Promise<string> {
  const response = await fetch(`${env.OLLAMA_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: input.model,
      prompt: input.prompt,
      system: input.system,
      images: input.images,
      stream: false,
      format: input.format,
      options: { temperature: input.temperature ?? 0.1 },
    }),
  });
  if (!response.ok) {
    throw new Error(`Ollama generate failed: ${response.status}`);
  }
  const data = (await response.json()) as { response?: string };
  return data.response ?? '';
}

export function stripThinkBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}
