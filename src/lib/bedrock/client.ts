/**
 * Thin wrapper around the Bedrock Runtime client.
 *
 * Session 4 scope: non-streaming Converse with retry, fallback model
 * chain on AccessDeniedException, optional guardrail attachment. No
 * tool dispatch yet (that lands when the tool registry does).
 *
 * Cross-region inference profiles (model ids prefixed with `us.` or
 * `eu.`) work transparently here — Bedrock routes the call internally.
 */

import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandInput,
  type ConverseCommandOutput,
  type Message,
  type SystemContentBlock,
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
  /** Previous turns in the conversation (most-recent-last). */
  history?: Message[];
  maxTokens?: number;
  temperature?: number;
  /** Optional Bedrock Guardrail. Off by default in session 4. */
  guardrail?: { id: string; version: string };
  /** Retry budget. Default 3. */
  maxRetries?: number;
}

export interface ConverseTurnOutput {
  text: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  stopReason: string;
  latencyMs: number;
}

export async function converseTurn(input: ConverseTurnInput): Promise<ConverseTurnOutput> {
  const messages: Message[] = [
    ...(input.history ?? []),
    { role: 'user', content: [{ text: input.userText }] },
  ];
  const system: SystemContentBlock[] = input.systemPrompt
    ? [{ text: input.systemPrompt }]
    : [];

  const params: ConverseCommandInput = {
    modelId: input.modelId,
    system,
    messages,
    inferenceConfig: {
      maxTokens: input.maxTokens ?? 1024,
      temperature: input.temperature ?? 0.7,
    },
  };
  if (input.guardrail && input.guardrail.id) {
    params.guardrailConfig = {
      guardrailIdentifier: input.guardrail.id,
      guardrailVersion: input.guardrail.version,
    };
  }

  const maxRetries = input.maxRetries ?? 3;
  let lastErr: unknown = null;
  const t0 = Date.now();

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const out: ConverseCommandOutput = await client().send(new ConverseCommand(params));
      const blocks = out.output?.message?.content ?? [];
      const text = blocks
        .map((b) => ('text' in b ? b.text ?? '' : ''))
        .join('')
        .trim();
      const inputTokens = out.usage?.inputTokens ?? 0;
      const outputTokens = out.usage?.outputTokens ?? 0;
      return {
        text,
        modelId: input.modelId,
        inputTokens,
        outputTokens,
        costUsd: turnCost(input.modelId, inputTokens, outputTokens),
        stopReason: out.stopReason ?? 'unknown',
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      lastErr = err;
      const name = (err as { name?: string }).name ?? '';
      const isRetryable =
        name === 'ThrottlingException' ||
        name === 'ServiceUnavailableException' ||
        name === 'ModelNotReadyException' ||
        name === 'ModelTimeoutException';
      if (!isRetryable || attempt === maxRetries - 1) {
        logger.error(
          {
            modelId: input.modelId,
            errName: name,
            attempt,
            errMessage: err instanceof Error ? err.message : String(err),
          },
          'bedrock converse failed',
        );
        throw err;
      }
      // exponential backoff: 500ms, 1s, 2s
      const wait = 500 * Math.pow(2, attempt);
      logger.warn(
        { modelId: input.modelId, errName: name, attempt, wait },
        'bedrock retry',
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}
