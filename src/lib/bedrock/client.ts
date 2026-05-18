/**
 * Bedrock Runtime client wrapper.
 *
 * Exposes:
 *   - converseTurn: single-shot, returns final text + usage
 *   - converseStreamTurn: streams text deltas via callback, returns final stats
 *
 * Cross-region inference profiles work transparently. Retry on
 * ThrottlingException + ServiceUnavailableException + ModelNotReady.
 * Tool dispatch (toolUse handling) lands in a follow-up commit once
 * the tool registry is wired.
 */

import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type ContentBlock,
  type ConverseCommandInput,
  type ConverseCommandOutput,
  type Message,
  type SystemContentBlock,
  type Tool as BedrockTool,
} from '@aws-sdk/client-bedrock-runtime';
import { logger } from '../../observability/logger.js';
import { turnCost } from './models.js';

const region = process.env.AWS_REGION ?? 'us-east-1';

let _client: BedrockRuntimeClient | null = null;
function client(): BedrockRuntimeClient {
  if (!_client) _client = new BedrockRuntimeClient({ region });
  return _client;
}

export interface ConverseTurnInput {
  modelId: string;
  systemPrompt: string;
  userText: string;
  /**
   * Optional pre-built user content blocks. When set, takes precedence
   * over `userText` — used for multimodal turns (image + text + PDF).
   */
  userContent?: ContentBlock[];
  /** Previous turns in the conversation (most-recent-last). */
  history?: Message[];
  maxTokens?: number;
  temperature?: number;
  /** Optional Bedrock Guardrail. Off when guardrail.id is empty or 'REPLACE_ME'. */
  guardrail?: { id: string; version: string };
  /** Retry budget. Default 3. */
  maxRetries?: number;
  /** Optional tool config. When set, Bedrock may emit toolUse blocks. */
  tools?: BedrockTool[];
}

export interface ConverseTurnOutput {
  text: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  /** Tokens read from the prompt cache (billed at the cache-read rate). */
  cacheReadInputTokens: number;
  /** Tokens written to the prompt cache (billed at the cache-write rate). */
  cacheWriteInputTokens: number;
  costUsd: number;
  stopReason: string;
  latencyMs: number;
}

export interface ConverseStreamCallbacks {
  /** Called with cumulative text after each chunk. */
  onChunk?: (cumulativeText: string) => void;
}

// Prompt caching is enabled by default. Set CCE_PROMPT_CACHE=0 to disable.
// Bedrock requires the cached prefix to be at least 1024 tokens for
// Sonnet/Opus and 2048 for Haiku, otherwise the cache point is silently
// ignored (and you just pay regular input pricing — no harm done).
const CACHE_ENABLED = process.env.CCE_PROMPT_CACHE !== '0';

function buildParams(input: ConverseTurnInput): ConverseCommandInput {
  const userContent =
    input.userContent && input.userContent.length > 0
      ? input.userContent
      : [{ text: input.userText }];
  const messages: Message[] = [
    ...(input.history ?? []),
    { role: 'user', content: userContent },
  ];

  // System content: text first, cachePoint last so Bedrock caches the
  // whole system prompt. The cache point is a no-op block — it just
  // marks the boundary. The runtime SDK accepts it via the same
  // SystemContentBlock union.
  const system: SystemContentBlock[] = input.systemPrompt
    ? CACHE_ENABLED
      ? [{ text: input.systemPrompt }, { cachePoint: { type: 'default' } }]
      : [{ text: input.systemPrompt }]
    : [];

  // Tool defs: cache point after the last tool. Tool schemas often
  // dominate the input bill, so this is the highest-leverage cache.
  const toolConfigParam =
    input.tools && input.tools.length > 0
      ? {
          toolConfig: {
            tools: CACHE_ENABLED
              ? [...input.tools, { cachePoint: { type: 'default' as const } }]
              : input.tools,
          },
        }
      : {};

  const params: ConverseCommandInput = {
    modelId: input.modelId,
    system,
    messages,
    inferenceConfig: {
      maxTokens: input.maxTokens ?? 1024,
      temperature: input.temperature ?? 0.7,
    },
    ...toolConfigParam,
  };
  if (input.guardrail && input.guardrail.id && input.guardrail.id !== 'REPLACE_ME') {
    params.guardrailConfig = {
      guardrailIdentifier: input.guardrail.id,
      guardrailVersion: input.guardrail.version,
    };
  }
  return params;
}

function isRetryable(name: string): boolean {
  return (
    name === 'ThrottlingException' ||
    name === 'ServiceUnavailableException' ||
    name === 'ModelNotReadyException' ||
    name === 'ModelTimeoutException'
  );
}

async function withRetry<T>(
  modelId: string,
  maxRetries: number,
  op: () => Promise<T>,
): Promise<T> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await op();
    } catch (err) {
      lastErr = err;
      const name = (err as { name?: string }).name ?? '';
      if (!isRetryable(name) || attempt === maxRetries - 1) {
        logger.error(
          {
            modelId,
            errName: name,
            attempt,
            errMessage: err instanceof Error ? err.message : String(err),
          },
          'bedrock call failed',
        );
        throw err;
      }
      const wait = 500 * Math.pow(2, attempt);
      logger.warn({ modelId, errName: name, attempt, wait }, 'bedrock retry');
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

export async function converseTurn(input: ConverseTurnInput): Promise<ConverseTurnOutput> {
  const params = buildParams(input);
  const maxRetries = input.maxRetries ?? 3;
  const t0 = Date.now();

  const out = await withRetry<ConverseCommandOutput>(
    input.modelId,
    maxRetries,
    () => client().send(new ConverseCommand(params)),
  );
  const blocks = out.output?.message?.content ?? [];
  const text = blocks
    .map((b) => ('text' in b ? b.text ?? '' : ''))
    .join('')
    .trim();
  const inputTokens = out.usage?.inputTokens ?? 0;
  const outputTokens = out.usage?.outputTokens ?? 0;
  const cacheReadInputTokens = out.usage?.cacheReadInputTokens ?? 0;
  const cacheWriteInputTokens = out.usage?.cacheWriteInputTokens ?? 0;
  return {
    text,
    modelId: input.modelId,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheWriteInputTokens,
    costUsd: turnCost(
      input.modelId,
      inputTokens,
      outputTokens,
      cacheReadInputTokens,
      cacheWriteInputTokens,
    ),
    stopReason: out.stopReason ?? 'unknown',
    latencyMs: Date.now() - t0,
  };
}

export async function converseStreamTurn(
  input: ConverseTurnInput,
  callbacks: ConverseStreamCallbacks = {},
): Promise<ConverseTurnOutput> {
  const params = buildParams(input);
  const maxRetries = input.maxRetries ?? 3;
  const t0 = Date.now();

  const stream = await withRetry(input.modelId, maxRetries, () =>
    client().send(new ConverseStreamCommand(params)),
  );

  let text = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadInputTokens = 0;
  let cacheWriteInputTokens = 0;
  let stopReason = 'unknown';

  if (stream.stream) {
    for await (const event of stream.stream) {
      if (event.contentBlockDelta?.delta?.text) {
        text += event.contentBlockDelta.delta.text;
        callbacks.onChunk?.(text);
      }
      if (event.messageStop?.stopReason) {
        stopReason = event.messageStop.stopReason;
      }
      if (event.metadata?.usage) {
        inputTokens = event.metadata.usage.inputTokens ?? 0;
        outputTokens = event.metadata.usage.outputTokens ?? 0;
        cacheReadInputTokens = event.metadata.usage.cacheReadInputTokens ?? 0;
        cacheWriteInputTokens = event.metadata.usage.cacheWriteInputTokens ?? 0;
        // Bedrock returns cache fields only when caching is active. Log the
        // raw usage shape once per call so we can verify whether the cache
        // is actually engaging.
        logger.info(
          {
            usageKeys: Object.keys(event.metadata.usage),
            cacheRead: cacheReadInputTokens,
            cacheWrite: cacheWriteInputTokens,
            inputTokens,
            outputTokens,
          },
          'bedrock stream usage',
        );
      }
    }
  }

  return {
    text: text.trim(),
    modelId: input.modelId,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheWriteInputTokens,
    costUsd: turnCost(
      input.modelId,
      inputTokens,
      outputTokens,
      cacheReadInputTokens,
      cacheWriteInputTokens,
    ),
    stopReason,
    latencyMs: Date.now() - t0,
  };
}
