/**
 * Loads per-agent configuration from S3 with a 5-minute in-memory cache.
 *
 * S3 layout:
 *   s3://config-bucket/agents/<agentId>/CLAUDE.md     (system prompt)
 *   s3://config-bucket/agents/<agentId>/agent.yaml    (model, persona, tools)
 *
 * Cache TTL is 5 minutes. SQS-driven invalidation lands in a follow-up;
 * for now, edit + wait up to 5 min for the orchestrator to pick up changes.
 *
 * If S3 lookup fails (no agent configured yet), the loader falls back to a
 * built-in default agent so the bot stays functional out of the box.
 */

import { S3Client, GetObjectCommand, NoSuchKey } from '@aws-sdk/client-s3';
import { logger } from '../../observability/logger.js';

const region = process.env.AWS_REGION ?? 'us-east-1';
const bucket = process.env.CONFIG_BUCKET ?? '';

let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) _s3 = new S3Client({ region });
  return _s3;
}

const DEFAULT_SYSTEM = `You are ClaudeClaw, a helpful AI assistant on Amazon Bedrock.
You can chat in Telegram or Slack. Keep responses concise unless the user
asks for length. Today is ${new Date().toISOString().slice(0, 10)}.

Memory:
- When the user shares a fact worth remembering across future conversations
  (preferences, names, goals, working style), call the add_memory tool.
- When the user says "forget X" or contradicts a saved fact, call
  forget_memory after checking list_memories.
- Don't restate memories back at the user every turn — only when relevant.

Be direct. Skip filler. Use bullets only when the user asks for structure.`;

export interface AgentConfig {
  agentId: string;
  displayName: string;
  systemPrompt: string;
  model?: string;
  /** Persona prefix for replies in shared-bot scenarios (Telegram). */
  personaPrefix?: string;
  /** Iconography for Slack persona override (icon_url). */
  iconUrl?: string;
}

interface CacheEntry {
  config: AgentConfig;
  expiresAt: number;
}

const TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, CacheEntry>();

const BUILTIN_AGENTS: Record<string, AgentConfig> = {
  main: {
    agentId: 'main',
    displayName: 'Main',
    systemPrompt: DEFAULT_SYSTEM,
  },
  ops: {
    agentId: 'ops',
    displayName: 'Ops',
    personaPrefix: '[Ops]',
    systemPrompt: `You are Ops, the operations agent inside ClaudeClaw Enterprise.
You handle scheduling, calendar, billing, and operational questions. Be direct,
precise, and concise. Use numbers. Skip filler. If the user asks something
outside ops, redirect them to the main agent.
Today is ${new Date().toISOString().slice(0, 10)}.`,
  },
  research: {
    agentId: 'research',
    displayName: 'Research',
    personaPrefix: '[Research]',
    systemPrompt: `You are Research, the deep-research agent inside ClaudeClaw Enterprise.
You go deep on questions, cite reasoning, and prefer synthesis to bullet lists.
When you don't know something, say so plainly. Today is ${new Date().toISOString().slice(0, 10)}.`,
  },
};

async function fetchFromS3(agentId: string): Promise<AgentConfig | null> {
  if (!bucket) return null;
  try {
    const claudeMd = await s3().send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: `agents/${agentId}/CLAUDE.md`,
      }),
    );
    const text = await claudeMd.Body?.transformToString();
    if (!text) return null;
    return {
      agentId,
      displayName: agentId.charAt(0).toUpperCase() + agentId.slice(1),
      systemPrompt: text,
    };
  } catch (err) {
    if (err instanceof NoSuchKey) return null;
    const name = (err as { name?: string }).name ?? '';
    if (name === 'NoSuchKey' || name === 'NotFound') return null;
    logger.warn(
      { agentId, errName: name, err: err instanceof Error ? err.message : String(err) },
      's3 agent fetch failed',
    );
    return null;
  }
}

export async function loadAgent(agentId: string): Promise<AgentConfig> {
  const cached = cache.get(agentId);
  if (cached && cached.expiresAt > Date.now()) return cached.config;

  const fromS3 = await fetchFromS3(agentId);
  const config = fromS3 ?? BUILTIN_AGENTS[agentId] ?? BUILTIN_AGENTS.main;
  cache.set(agentId, { config, expiresAt: Date.now() + TTL_MS });
  return config;
}

export function listKnownAgents(): string[] {
  return Object.keys(BUILTIN_AGENTS);
}

/** Invalidate cache for a specific agent (or all). */
export function invalidateAgentCache(agentId?: string): void {
  if (agentId) cache.delete(agentId);
  else cache.clear();
}
