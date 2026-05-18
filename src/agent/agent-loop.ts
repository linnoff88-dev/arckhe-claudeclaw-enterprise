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

const TOOL_TURN_LIMIT = 5;
const region = process.env.AWS_REGION ?? 'us-east-1';

let _client: BedrockRuntimeClient | null = null;
function client(): BedrockRuntimeClient {
  if (!_client) _client = new BedrockRuntimeClient({ region });
  return _client;
}

export interface AgentTurnRequest {
  agentId: string;
  chatId: string;
  userText: string;
  history: Turn[];
  modelOverride?: string;
  onChunk?: (cumulativeText: string) => void;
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

export async function runAgentTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
  const agent = await loadAgent(req.agentId);
  const modelId = req.modelOverride || agent.model || pickDefaultModel(process.env);
  if (!modelId) {
    throw new Error('No Bedrock model configured');
  }
  const guardrailId = process.env.BEDROCK_GUARDRAIL_ID;
  const guardrailVersion = process.env.BEDROCK_GUARDRAIL_VERSION ?? 'DRAFT';
  const toolList: BedrockTool[] = tools.listFor(req.agentId);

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
  const messages: Message[] = [
    ...turnsToMessages(req.history),
    { role: 'user', content: [{ text: req.userText }] },
  ];

  const streamCallbacks: ConverseStreamCallbacks = {};
  if (req.onChunk) streamCallbacks.onChunk = req.onChunk;

  const initial = await converseStreamTurn(
    {
      modelId,
      systemPrompt: agent.systemPrompt,
      userText: req.userText,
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
    logger.info(
      {
        agentId: req.agentId,
        chatId: req.chatId,
        modelId,
        inputTokens: initial.inputTokens,
        outputTokens: initial.outputTokens,
        costUsd: initial.costUsd,
        latencyMs: initial.latencyMs,
        stopReason: initial.stopReason,
      },
      'agent turn complete',
    );
    return {
      text: initial.text,
      modelId: initial.modelId,
      costUsd: initial.costUsd,
      latencyMs: Date.now() - t0,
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
  let toolCallCount = 0;
  let lastText = '';

  for (let turn = 0; turn < TOOL_TURN_LIMIT; turn++) {
    const resp = await client().send(
      new ConverseCommand({
        modelId,
        system: [{ text: agent.systemPrompt }],
        messages,
        inferenceConfig: { maxTokens: 1024, temperature: 0.7 },
        toolConfig: toolList.length > 0 ? { tools: toolList } : undefined,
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
  const costUsd = turnCost(modelId, totalIn, totalOut);

  logger.info(
    {
      agentId: req.agentId,
      chatId: req.chatId,
      modelId,
      inputTokens: totalIn,
      outputTokens: totalOut,
      toolCallCount,
      costUsd,
      latencyMs: Date.now() - t0,
    },
    'agent turn complete (with tools)',
  );

  return {
    text: finalText,
    modelId,
    costUsd,
    latencyMs: Date.now() - t0,
    inputTokens: totalIn,
    outputTokens: totalOut,
    toolCallCount,
  };
}
