/**
 * Multi-agent tools — send_dm (queue a task to another agent),
 * read_inbox (drain my own queue), log_to_hive + search_hive
 * (cross-agent shared notes).
 *
 * Sending is deliberately fire-and-forget: the recipient picks up its
 * inbox on its next turn (or via /api/inter-agent/drain). Keeping it
 * asynchronous avoids an N+1 model invocation cascade when ops asks
 * research to do something at the end of a long turn.
 */

import type { Tool as BedrockTool } from '@aws-sdk/client-bedrock-runtime';
import { tools } from './registry.js';
import {
  listInbox,
  markStatus,
  sendInterAgent,
} from '../state/inter-agent-tasks-repo.js';
import {
  logToHive,
  recentHive,
  searchHiveByTopic,
  searchHiveText,
} from '../state/hive-mind-repo.js';
import { listKnownAgents } from '../config/agent-loader.js';

function spec(name: string, description: string, schema: unknown): BedrockTool {
  return {
    toolSpec: {
      name,
      description,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      inputSchema: { json: schema as any },
    },
  };
}

tools.register('send_dm', {
  spec: spec(
    'send_dm',
    'Queue a message for another agent in this deployment. Use when you need to delegate work ("research, dig into X") or just brief another agent ("ops, fyi, the user is on vacation next week"). The recipient picks up the message the next time it runs.',
    {
      type: 'object',
      required: ['to_agent', 'message'],
      properties: {
        to_agent: {
          type: 'string',
          description: 'The agent id (e.g. "ops", "research"). Use list_agents to discover.',
        },
        message: {
          type: 'string',
          description: 'The message body. Be specific — the recipient has no access to our conversation.',
        },
        intent: {
          type: 'string',
          enum: ['fyi', 'request'],
          description: '"fyi" if no reply expected, "request" if you want the recipient to act and report back. Defaults to "fyi".',
        },
      },
    },
  ),
  async invoke(args, ctx) {
    const toAgent = String(args.to_agent ?? '').trim();
    if (!toAgent) return { text: 'to_agent is required', isError: true };
    if (toAgent === ctx.agentId) {
      return {
        text: `You cannot DM yourself (${toAgent}). Use add_memory if you want to save a note for later.`,
        isError: true,
      };
    }
    const known = listKnownAgents();
    if (!known.includes(toAgent)) {
      return {
        text: `Unknown agent '${toAgent}'. Known: ${known.join(', ')}.`,
        isError: true,
      };
    }
    const message = String(args.message ?? '').trim();
    if (!message) return { text: 'message is required', isError: true };
    const intent =
      args.intent === 'request' ? 'request' : ('fyi' as const);
    const task = await sendInterAgent({
      fromAgent: ctx.agentId,
      fromChat: ctx.chatId,
      toAgent,
      toChat: ctx.chatId,
      messageText: message,
      intent,
    });
    return {
      text: `Queued ${intent} for ${toAgent} (task ${task.id.slice(0, 8)}).`,
    };
  },
});

tools.register('read_inbox', {
  spec: spec(
    'read_inbox',
    'Read messages other agents have sent to you. Returns up to N un-completed inbox items. Use at the start of a long turn when the user asks "any messages from ops?" or "what does research want me to do".',
    {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 25,
          description: 'Max items to return. Defaults to 10.',
        },
        mark_delivered: {
          type: 'boolean',
          description: 'If true (default), each returned item is marked delivered so it won\'t reappear unless you explicitly re-list.',
        },
      },
    },
  ),
  async invoke(args, ctx) {
    const limit = Number.isFinite(args.limit) ? Number(args.limit) : 10;
    const markDelivered = args.mark_delivered !== false;
    const rows = await listInbox(ctx.agentId, limit, ['queued', 'delivered']);
    if (rows.length === 0) return { text: 'Inbox is empty.' };
    if (markDelivered) {
      await Promise.all(
        rows
          .filter((r) => r.status === 'queued')
          .map((r) => markStatus(r, 'delivered')),
      );
    }
    const lines = rows.map(
      (r) =>
        `- [${r.id.slice(0, 8)}] from ${r.fromAgent} (${r.intent}, ${r.status}): ${r.messageText.slice(0, 200)}`,
    );
    return { text: `${rows.length} inbox items:\n${lines.join('\n')}` };
  },
});

tools.register('log_to_hive', {
  spec: spec(
    'log_to_hive',
    'Save a note to the Hive Mind — a cross-agent, cross-chat shared scratchpad. Use for facts ANY agent on ANY chat should know later (e.g. "Mark prefers Sonnet 4.6 for code review", "the product launch is on 2026-06-01"). For per-chat preferences use add_memory instead.',
    {
      type: 'object',
      required: ['content'],
      properties: {
        content: {
          type: 'string',
          description: 'The note text.',
        },
        topic: {
          type: 'string',
          description: 'Optional short topic so search_hive can find related notes. Examples: "product", "users.mark", "ops.outages".',
        },
        importance: {
          type: 'integer',
          minimum: 0,
          maximum: 100,
          description: 'Importance 0-100, default 50.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tags for filtering.',
        },
      },
    },
  ),
  async invoke(args, ctx) {
    const content = String(args.content ?? '').trim();
    if (!content) return { text: 'content is required', isError: true };
    const topic = typeof args.topic === 'string' ? args.topic.trim() : undefined;
    const importance = Number.isFinite(args.importance)
      ? Number(args.importance)
      : 50;
    const tags = Array.isArray(args.tags) ? (args.tags as string[]) : [];
    const note = await logToHive({
      authorAgentId: ctx.agentId,
      authorChatId: ctx.chatId,
      content,
      ...(topic ? { topic } : {}),
      importance,
      tags,
    });
    return {
      text: `Logged hive note ${note.id.slice(0, 8)}${topic ? ` under topic '${topic}'` : ''}.`,
    };
  },
});

tools.register('search_hive', {
  spec: spec(
    'search_hive',
    'Search the Hive Mind for relevant cross-agent notes. Pass a topic for an exact-match index lookup, or a free-text query for a slower substring scan, or neither for the most recent notes.',
    {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'Exact topic to look up.',
        },
        query: {
          type: 'string',
          description: 'Free-text search (case-insensitive substring).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 25,
          description: 'Max notes to return. Defaults to 10.',
        },
      },
    },
  ),
  async invoke(args) {
    const limit = Number.isFinite(args.limit) ? Number(args.limit) : 10;
    let notes;
    if (typeof args.topic === 'string' && args.topic.trim()) {
      notes = await searchHiveByTopic(args.topic.trim(), limit);
    } else if (typeof args.query === 'string' && args.query.trim()) {
      notes = await searchHiveText(args.query.trim(), limit);
    } else {
      notes = await recentHive(limit);
    }
    if (notes.length === 0) return { text: 'No hive notes match.' };
    const lines = notes.map(
      (n) =>
        `- [${n.id.slice(0, 8)}] (${n.authorAgentId}, imp ${n.importance}${n.topic ? `, ${n.topic}` : ''}) ${n.content}`,
    );
    return { text: `${notes.length} hive notes:\n${lines.join('\n')}` };
  },
});
