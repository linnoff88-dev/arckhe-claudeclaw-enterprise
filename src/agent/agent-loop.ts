/**
 * Agent loop. Builds a request from the agent's configured system prompt
 * + prior turns + the new user message, calls Bedrock (streaming when a
 * callback is provided), dispatches any tool_use blocks the model emits,
 * and returns the final text + usage.
 *
 * Tool dispatch is iterative: model emits toolUse → handler runs →
 * result appended → call Converse again → repeat until end_turn. Capped
 * at TOOL_TURN_LIMIT to avoid runaway loops.
 */

import {
  ConverseCommand,
  type ContentBlock,
  type ImageFormat as BedrockImageFormat,
  type DocumentFormat as BedrockDocumentFormat,
  type Message,
  type Tool as BedrockTool,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import {
  converseStreamTurn,
  type ConverseStreamCallbacks,
} from '../lib/bedrock/client.js';
import { pickDefaultModel, turnCost } from '../lib/bedrock/models.js';
import { loadAgent } from '../lib/config/agent-loader.js';
import { tools } from '../lib/tools/registry.js';
import { logger, truncateForLog } from '../observability/logger.js';
import type { Turn } from '../lib/state/sessions-repo.js';
import { isKillSwitchActive } from '../lib/state/kill-switches-repo.js';
import { topMemoriesByImportance } from '../lib/state/memories-repo.js';
import { writeAudit } from '../lib/audit/audit-writer.js';
import { recordUsage } from '../lib/usage/token-tracker.js';

const TOOL_TURN_LIMIT = 5;
const region = process.env.AWS_REGION ?? 'us-east-1';

let _client: BedrockRuntimeClient | null = null;
function client(): BedrockRuntimeClient {
  if (!_client) _client = new BedrockRuntimeClient({ region });
  return _client;
}

export interface AttachmentBlock {
  /** image or document */
  kind: 'image' | 'document';
  format: BedrockImageFormat | BedrockDocumentFormat;
  /** raw bytes (base64-decoded). Bedrock SDK accepts Uint8Array. */
  bytes: Uint8Array;
  /** Required for document blocks; ignored for images. */
  name?: string;
}

export interface AgentTurnRequest {
  agentId: string;
  chatId: string;
  userText: string;
  history: Turn[];
  modelOverride?: string;
  onChunk?: (cumulativeText: string) => void;
  surface?: 'telegram' | 'slack' | 'dashboard' | 'system';
  /** Inline attachments (image, PDF) sent with the user message. */
  attachments?: AttachmentBlock[];
}

export class KillSwitchActiveError extends Error {
  constructor(public reason: string) {
    super(`bedrock_global kill switch active: ${reason}`);
    this.name = 'KillSwitchActiveError';
  }
}

async function buildSystemPrompt(
  agentId: string,
  chatId: string,
  basePrompt: string,
): Promise<string> {
  const memories = await topMemoriesByImportance(agentId, chatId, 10).catch(() => []);
  if (memories.length === 0) return basePrompt;
  const block = memories
    .map((m) => `- ${m.content}`)
    .join('\n');
  return `${basePrompt}\n\n<long_term_memory>\nFacts you've learned about this user in earlier conversations:\n${block}\n</long_term_memory>`;
}

export interface AgentTurnResponse {
  text: string;
  modelId: string;
  costUsd: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  toolCallCount: number;
}

function turnsToMessages(turns: Turn[]): Message[] {
  return turns.map((t) => ({
    role: t.role,
    content: [{ text: t.text }],
  }));
}

function buildUserContent(
  userText: string,
  attachments?: AttachmentBlock[],
): ContentBlock[] {
  if (!attachments || attachments.length === 0) {
    return userText ? [{ text: userText }] : [{ text: '(no text)' }];
  }
  const blocks: ContentBlock[] = [];
  for (const att of attachments) {
    if (att.kind === 'image') {
      blocks.push({
        image: {
          format: att.format as BedrockImageFormat,
          source: { bytes: att.bytes },
        },
      });
    } else {
      blocks.push({
        document: {
          format: att.format as BedrockDocumentFormat,
          name: (att.name ?? 'document').replace(/[^A-Za-z0-9._-]/g, '_'),
          source: { bytes: att.bytes },
        },
      });
    }
  }
  // Bedrock requires text last when mixed with media; describe-then-text works fine.
  blocks.push({ text: userText || 'What can you tell me about this?' });
  return blocks;
}

export async function runAgentTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
  const surface = req.surface ?? 'system';
  const agent = await loadAgent(req.agentId);
  const modelId = req.modelOverride || agent.model || pickDefaultModel(process.env);
  if (!modelId) {
    throw new Error('No Bedrock model configured');
  }
  const guardrailId = process.env.BEDROCK_GUARDRAIL_ID;
  const guardrailVersion = process.env.BEDROCK_GUARDRAIL_VERSION ?? 'DRAFT';

  // Global kill switch check — short-circuits before we burn any Bedrock spend.
  const killed = await isKillSwitchActive('bedrock_global');
  if (killed.active) {
    void writeAudit({
      action: 'kill_switch_blocked',
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      detail: { switch: 'bedrock_global', reason: killed.reason },
      result: 'blocked',
    });
    throw new KillSwitchActiveError(killed.reason ?? 'no reason given');
  }

  // Tool-use kill switch: bedrock still runs but no tools attached.
  const toolsKilled = await isKillSwitchActive('tool_use');
  const toolList: BedrockTool[] = toolsKilled.active ? [] : tools.listFor(req.agentId);
  const systemPromptWithMemories = await buildSystemPrompt(
    req.agentId,
    req.chatId,
    agent.systemPrompt,
  );

  logger.info(
    {
      agentId: req.agentId,
      chatId: req.chatId,
      modelId,
      historyLen: req.history.length,
      tools: toolList.length,
      prompt: truncateForLog(req.userText, 80),
    },
    'agent turn started',
  );

  // Phase A: streamed first call (no tool dispatch yet — streaming +
  // tool-use simultaneously is awkward to handle). If the model wants
  // to use a tool, we resend non-streaming with the same context and
  // dispatch from there.
  const t0 = Date.now();
  const userContent = buildUserContent(req.userText, req.attachments);
  const messages: Message[] = [
    ...turnsToMessages(req.history),
    { role: 'user', content: userContent },
  ];

  const streamCallbacks: ConverseStreamCallbacks = {};
  if (req.onChunk) streamCallbacks.onChunk = req.onChunk;

  const initial = await converseStreamTurn(
    {
      modelId,
      systemPrompt: systemPromptWithMemories,
      userText: req.userText,
      userContent,
      history: turnsToMessages(req.history),
      guardrail:
        guardrailId && guardrailId !== 'REPLACE_ME'
          ? { id: guardrailId, version: guardrailVersion }
          : undefined,
      tools: toolList.length > 0 ? toolList : undefined,
    },
    streamCallbacks,
  );

  // If the stream stopped naturally without tool use, we're done.
  if (initial.stopReason !== 'tool_use') {
    const latencyMs = Date.now() - t0;
    logger.info(
      {
        agentId: req.agentId,
        chatId: req.chatId,
        modelId,
        inputTokens: initial.inputTokens,
        outputTokens: initial.outputTokens,
        costUsd: initial.costUsd,
        latencyMs,
        stopReason: initial.stopReason,
      },
      'agent turn complete',
    );
    void recordUsage({
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      modelId: initial.modelId,
      inputTokens: initial.inputTokens,
      outputTokens: initial.outputTokens,
      cacheReadInputTokens: initial.cacheReadInputTokens,
      cacheWriteInputTokens: initial.cacheWriteInputTokens,
      costUsd: initial.costUsd,
      latencyMs,
      toolCallCount: 0,
    });
    void writeAudit({
      action: 'agent_turn',
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      modelId: initial.modelId,
      inputTokens: initial.inputTokens,
      outputTokens: initial.outputTokens,
      costUsd: initial.costUsd,
      latencyMs,
      detail: {
        cacheReadInputTokens: initial.cacheReadInputTokens,
        cacheWriteInputTokens: initial.cacheWriteInputTokens,
      },
      result: 'ok',
    });
    return {
      text: initial.text,
      modelId: initial.modelId,
      costUsd: initial.costUsd,
      latencyMs,
      inputTokens: initial.inputTokens,
      outputTokens: initial.outputTokens,
      toolCallCount: 0,
    };
  }

  // Tool-use path: re-issue non-streaming so we get back the full
  // content blocks and can dispatch tools. Each tool result extends
  // the messages array; loop until end_turn or limit.
  logger.info(
    { agentId: req.agentId, chatId: req.chatId },
    'tool-use detected, switching to non-streaming dispatch',
  );

  let totalIn = initial.inputTokens;
  let totalOut = initial.outputTokens;
  let totalCacheRead = initial.cacheReadInputTokens;
  let totalCacheWrite = initial.cacheWriteInputTokens;
  let toolCallCount = 0;
  let lastText = '';

  const cacheEnabled = process.env.CCE_PROMPT_CACHE !== '0';
  const cachedSystem = cacheEnabled
    ? [{ text: systemPromptWithMemories }, { cachePoint: { type: 'default' as const } }]
    : [{ text: systemPromptWithMemories }];
  const cachedTools =
    toolList.length > 0
      ? {
          toolConfig: {
            tools: cacheEnabled
              ? [...toolList, { cachePoint: { type: 'default' as const } }]
              : toolList,
          },
        }
      : {};

  for (let turn = 0; turn < TOOL_TURN_LIMIT; turn++) {
    const resp = await client().send(
      new ConverseCommand({
        modelId,
        system: cachedSystem,
        messages,
        inferenceConfig: { maxTokens: 1024, temperature: 0.7 },
        ...cachedTools,
        ...(guardrailId && guardrailId !== 'REPLACE_ME'
          ? {
              guardrailConfig: {
                guardrailIdentifier: guardrailId,
                guardrailVersion,
              },
            }
          : {}),
      }),
    );

    totalIn += resp.usage?.inputTokens ?? 0;
    totalOut += resp.usage?.outputTokens ?? 0;
    totalCacheRead += resp.usage?.cacheReadInputTokens ?? 0;
    totalCacheWrite += resp.usage?.cacheWriteInputTokens ?? 0;

    const assistantContent: ContentBlock[] = resp.output?.message?.content ?? [];
    messages.push({ role: 'assistant', content: assistantContent });

    const textBlocks = assistantContent
      .filter((b): b is { text: string } => 'text' in b)
      .map((b) => b.text);
    lastText = textBlocks.join('').trim();
    if (req.onChunk && lastText) req.onChunk(lastText);

    const toolUses = assistantContent.filter(
      (b): b is { toolUse: ToolUseBlock } => 'toolUse' in b,
    );
    if (toolUses.length === 0 || resp.stopReason !== 'tool_use') {
      break;
    }

    const toolResults: ContentBlock[] = [];
    for (const block of toolUses) {
      toolCallCount++;
      const tu = block.toolUse;
      const args = (tu.input as Record<string, unknown> | undefined) ?? {};
      logger.info(
        { agentId: req.agentId, chatId: req.chatId, tool: tu.name, args },
        'invoking tool',
      );
      const result = await tools.invoke(tu.name ?? '', args, {
        agentId: req.agentId,
        chatId: req.chatId,
      });
      toolResults.push({
        toolResult: {
          toolUseId: tu.toolUseId ?? '',
          content: [{ text: result.text }],
          status: result.isError ? 'error' : 'success',
        },
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  const finalText = lastText || '(no response)';
  const costUsd = turnCost(modelId, totalIn, totalOut, totalCacheRead, totalCacheWrite);
  const latencyMs = Date.now() - t0;

  logger.info(
    {
      agentId: req.agentId,
      chatId: req.chatId,
      modelId,
      inputTokens: totalIn,
      outputTokens: totalOut,
      cacheReadInputTokens: totalCacheRead,
      cacheWriteInputTokens: totalCacheWrite,
      toolCallCount,
      costUsd,
      latencyMs,
    },
    'agent turn complete (with tools)',
  );
  void recordUsage({
    agentId: req.agentId,
    chatId: req.chatId,
    surface,
    modelId,
    inputTokens: totalIn,
    outputTokens: totalOut,
    cacheReadInputTokens: totalCacheRead,
    cacheWriteInputTokens: totalCacheWrite,
    costUsd,
    latencyMs,
    toolCallCount,
  });
  void writeAudit({
    action: 'agent_turn',
    agentId: req.agentId,
    chatId: req.chatId,
    surface,
    modelId,
    inputTokens: totalIn,
    outputTokens: totalOut,
    costUsd,
    latencyMs,
    detail: {
      toolCallCount,
      cacheReadInputTokens: totalCacheRead,
      cacheWriteInputTokens: totalCacheWrite,
    },
    result: 'ok',
  });

  return {
    text: finalText,
    modelId,
    costUsd,
    latencyMs,
    inputTokens: totalIn,
    outputTokens: totalOut,
    toolCallCount,
  };
}
