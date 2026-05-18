/**
 * Agent loop, session-4 baseline.
 *
 * Takes a normalized incoming message + agent identity, builds a
 * minimal prompt (hardcoded system + the user's text), calls Bedrock,
 * and returns the response text + usage stats.
 *
 * Session 5+ adds:
 *   - CLAUDE.md per agent from S3
 *   - conversation history from sessions table
 *   - memory + hive_mind context injection
 *   - tool dispatch
 */

import { converseTurn } from '../lib/bedrock/client.js';
import { pickDefaultModel } from '../lib/bedrock/models.js';
import { logger, truncateForLog } from '../observability/logger.js';

const DEFAULT_SYSTEM_PROMPT = `You are ClaudeClaw, a helpful AI assistant running on Amazon Bedrock.
You're talking to a user through Telegram. Keep responses concise (1-3 short paragraphs)
unless the user explicitly asks for length. Don't use markdown headings or bullet points
unless the user asks for structure — Telegram renders plain text best.
Today is ${new Date().toISOString().slice(0, 10)}.`;

export interface AgentTurnRequest {
  agentId: string;
  userText: string;
}

export interface AgentTurnResponse {
  text: string;
  modelId: string;
  costUsd: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}

export async function runAgentTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
  const modelId = pickDefaultModel(process.env);
  if (!modelId) {
    throw new Error('No Bedrock model configured; check BEDROCK_*_MODEL env');
  }
  const guardrailId = process.env.BEDROCK_GUARDRAIL_ID;
  const guardrailVersion = process.env.BEDROCK_GUARDRAIL_VERSION ?? 'DRAFT';

  logger.info(
    { agentId: req.agentId, modelId, prompt: truncateForLog(req.userText, 80) },
    'agent turn started',
  );

  const result = await converseTurn({
    modelId,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    userText: req.userText,
    guardrail:
      guardrailId && guardrailId !== 'REPLACE_ME'
        ? { id: guardrailId, version: guardrailVersion }
        : undefined,
  });

  logger.info(
    {
      agentId: req.agentId,
      modelId,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
      latencyMs: result.latencyMs,
    },
    'agent turn complete',
  );

  return {
    text: result.text,
    modelId: result.modelId,
    costUsd: result.costUsd,
    latencyMs: result.latencyMs,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
  };
}
