/**
 * Model registry. Resolves the configured model id and pricing.
 *
 * Model ids come from env vars set at deploy time. At session-3 the env
 * is populated by `scripts/setup.ts` calling `ListInferenceProfiles` and
 * picking the latest version of each family (Opus, Sonnet, Haiku).
 *
 * If you ever need to swap models without redeploying, edit Secrets
 * Manager or env directly and roll the Fargate service.
 */

export interface ModelSpec {
  id: string;
  family: 'opus' | 'sonnet' | 'haiku';
  inputPricePer1M: number; // USD
  outputPricePer1M: number; // USD
  contextWindow: number; // tokens
}

export const KNOWN_PRICING: Record<string, Omit<ModelSpec, 'id'>> = {
  opus: {
    family: 'opus',
    inputPricePer1M: 15,
    outputPricePer1M: 75,
    contextWindow: 200_000,
  },
  sonnet: {
    family: 'sonnet',
    inputPricePer1M: 3,
    outputPricePer1M: 15,
    contextWindow: 200_000,
  },
  haiku: {
    family: 'haiku',
    inputPricePer1M: 0.8,
    outputPricePer1M: 4,
    contextWindow: 200_000,
  },
};

function familyFromId(modelId: string): 'opus' | 'sonnet' | 'haiku' {
  if (/opus/i.test(modelId)) return 'opus';
  if (/sonnet/i.test(modelId)) return 'sonnet';
  return 'haiku';
}

export function resolveModel(modelId: string): ModelSpec {
  const family = familyFromId(modelId);
  return { id: modelId, ...KNOWN_PRICING[family] };
}

export function pickDefaultModel(env: NodeJS.ProcessEnv): string {
  return (
    env.BEDROCK_DEFAULT_MODEL ??
    env.BEDROCK_SONNET_MODEL ??
    env.BEDROCK_OPUS_MODEL ??
    env.BEDROCK_HAIKU_MODEL ??
    ''
  );
}

/** Compute USD cost for a single turn. */
export function turnCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const m = resolveModel(modelId);
  return (
    (inputTokens / 1_000_000) * m.inputPricePer1M +
    (outputTokens / 1_000_000) * m.outputPricePer1M
  );
}
