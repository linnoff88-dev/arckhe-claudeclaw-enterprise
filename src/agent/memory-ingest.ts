/**
 * Memory ingest — summarize evicted turns into a long-term memory.
 *
 * Triggered when the rolling session window (20 turns) is about to
 * evict older messages. We hand the dropped chunk to Haiku 4.5 and ask
 * it to distill anything worth keeping. The output gets stored as a
 * single memory row tagged `summary` with importance 70.
 *
 * Haiku is intentional: this runs on every Nth turn, so cost matters
 * way more than quality. A single ingest call is ~$0.0003.
 */

import { converseTurn } from '../lib/bedrock/client.js';
import { isKillSwitchActive } from '../lib/state/kill-switches-repo.js';
import { addMemory } from '../lib/state/memories-repo.js';
import { logger, truncateForLog } from '../observability/logger.js';
import type { Turn } from '../lib/state/sessions-repo.js';

const HAIKU =
  process.env.BEDROCK_HAIKU_MODEL ?? 'us.anthropic.claude-haiku-4-5-20251001-v1:0';

const SYSTEM = `You distill short chat conversations into 1-3 durable facts the assistant should remember about the user across future conversations. Skip greetings, banter, and one-time questions. Skip facts already implicit in the user's previous messages. Output: a single short paragraph (≤ 80 words). If nothing is worth remembering, output exactly "NONE".`;

export async function ingestEvictedTurns(args: {
  agentId: string;
  chatId: string;
  evicted: Turn[];
}): Promise<{ stored: boolean; summary?: string }> {
  if (args.evicted.length === 0) return { stored: false };
  const [killed, ingestKilled] = await Promise.all([
    isKillSwitchActive('memory_writes'),
    isKillSwitchActive('memory_ingest_disabled'),
  ]);
  if (killed.active || ingestKilled.active) {
    logger.info(
      {
        agentId: args.agentId,
        chatId: args.chatId,
        reason: killed.active ? killed.reason : ingestKilled.reason,
        switch: killed.active ? 'memory_writes' : 'memory_ingest_disabled',
      },
      'memory ingest skipped (kill switch)',
    );
    return { stored: false };
  }
  const transcript = args.evicted
    .map((t) => `${t.role}: ${t.text}`)
    .join('\n')
    .slice(0, 8000);
  try {
    const out = await converseTurn({
      modelId: HAIKU,
      systemPrompt: SYSTEM,
      userText: `Transcript:\n${transcript}`,
      maxTokens: 200,
      temperature: 0.2,
    });
    const summary = out.text.trim();
    if (!summary || /^none\.?$/i.test(summary)) {
      logger.info(
        { agentId: args.agentId, chatId: args.chatId },
        'memory ingest: nothing worth keeping',
      );
      return { stored: false };
    }
    await addMemory({
      agentId: args.agentId,
      chatId: args.chatId,
      content: summary,
      importance: 70,
      tags: ['summary', 'ingest'],
      source: 'ingest',
    });
    logger.info(
      {
        agentId: args.agentId,
        chatId: args.chatId,
        summary: truncateForLog(summary, 120),
      },
      'memory ingest stored',
    );
    return { stored: true, summary };
  } catch (err) {
    logger.warn(
      {
        agentId: args.agentId,
        chatId: args.chatId,
        errMessage: err instanceof Error ? err.message : String(err),
      },
      'memory ingest failed',
    );
    return { stored: false };
  }
}
