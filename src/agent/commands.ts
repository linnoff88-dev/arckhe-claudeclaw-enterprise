/**
 * Slash command router. Runs before the agent loop.
 *
 * Commands:
 *   /newchat            wipe conversation history for this chat+agent
 *   /model <id>         set per-chat model override (Bedrock model id)
 *   /model              show current model
 *   /reset              alias for /newchat
 *   /help               list available commands
 *   /status             show env, model, history length
 *   /agents             list available agents
 *   /agent <id>         set sticky agent for this chat (via session)
 *
 * Returns a CommandResult with the reply text and any side effect already
 * applied. If the input wasn't a command, returns null and the caller
 * proceeds with the normal agent loop.
 */

import {
  clearSession,
  setModelOverride,
  getSession,
} from '../lib/state/sessions-repo.js';
import { listKnownAgents } from '../lib/config/agent-loader.js';
import { pickDefaultModel, resolveModel, listAvailableModels } from '../lib/bedrock/models.js';
import {
  createMeeting,
  getMeeting,
  endMeeting,
} from '../lib/warroom/meetings-repo.js';
import { publishTurn, getHistory } from '../lib/warroom/publisher.js';

export interface CommandResult {
  reply: string;
  /** If the command rerouted the message to an agent, the cleaned text. */
  forwardedText?: string;
  /** Agent the message should be forwarded to (e.g., after /agent ops hi). */
  forwardedAgentId?: string;
}

const HELP_TEXT = [
  '/newchat — start a fresh conversation (wipes history for this chat)',
  '/model — show current model + available models with context windows',
  '/model <label> — switch model (opus, opus-1m, sonnet, sonnet-1m, haiku)',
  '/context — show context window usage (tokens used / remaining)',
  '/warroom — manage war rooms (create, join, say, history, end)',
  '/agents — list available agents',
  '/agent <id> [message] — talk to a specific agent',
  '/status — show env, model, history length',
  '/help — show this list',
].join('\n');

export async function runCommand(
  agentId: string,
  chatId: string,
  text: string,
): Promise<CommandResult | null> {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = trimmed.match(/^\/(\w+)(?:\s+(.*))?$/s);
  if (!match) return null;
  const cmd = match[1].toLowerCase();
  const rest = (match[2] ?? '').trim();
  const known = listKnownAgents();

  switch (cmd) {
    case 'start':
    case 'help':
      return {
        reply:
          `ClaudeClaw Enterprise on AWS Bedrock.\n\n${HELP_TEXT}\n\nJust send a message to chat — by default you talk to the 'main' agent.`,
      };

    case 'newchat':
    case 'reset':
      await clearSession(agentId, chatId);
      return { reply: 'Conversation cleared. Send a message to start fresh.' };

    case 'model': {
      const session = await getSession(agentId, chatId);
      const available = listAvailableModels(process.env);
      if (!rest) {
        const current = session?.modelOverride ?? pickDefaultModel(process.env);
        const currentSpec = resolveModel(current);
        const lines = [
          `Current: ${current}`,
          `Context: ${formatTokenCount(currentSpec.contextWindow)}`,
          '',
          'Available models:',
          ...available.map(m => {
            const active = m.id === current ? ' (active)' : '';
            return `  ${m.label} — ${formatTokenCount(m.contextWindow)}${active}`;
          }),
          '',
          'Switch: /model <label>  (e.g., /model sonnet-1m)',
        ];
        return { reply: lines.join('\n') };
      }
      if (rest === 'reset' || rest === 'default') {
        await setModelOverride(agentId, chatId, null);
        return { reply: `Model override cleared. Using default: ${pickDefaultModel(process.env)}` };
      }
      const match = available.find(m => m.label === rest.toLowerCase() || m.id === rest);
      if (match) {
        await setModelOverride(agentId, chatId, match.id);
        return { reply: `Model set to: ${match.label} (${formatTokenCount(match.contextWindow)} context)\n${match.id}` };
      }
      await setModelOverride(agentId, chatId, rest);
      return { reply: `Model set to: ${rest}` };
    }

    case 'context': {
      const session = await getSession(agentId, chatId);
      if (!session?.lastInputTokens || !session?.contextWindow) {
        return { reply: 'No context data yet. Send a message first, then try /context again.' };
      }
      const used = session.lastInputTokens;
      const total = session.contextWindow;
      const remaining = total - used;
      const pct = Math.round((used / total) * 100);
      const barLen = 20;
      const filled = Math.round((pct / 100) * barLen);
      const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
      const model = session.lastModelId ?? 'unknown';
      const lines = [
        `Context usage: ${formatTokenCount(used)} / ${formatTokenCount(total)} (${pct}%)`,
        `[${bar}]`,
        `Remaining: ~${formatTokenCount(remaining)}`,
        `Model: ${model}`,
        `History: ${session.turns.length} turns`,
      ];
      return { reply: lines.join('\n') };
    }

    case 'status': {
      const session = await getSession(agentId, chatId);
      const model = session?.modelOverride ?? pickDefaultModel(process.env);
      const lines = [
        `agent: ${agentId}`,
        `model: ${model}`,
        `history: ${session?.turns.length ?? 0} turn(s)`,
        `env: ${process.env.NODE_ENV ?? 'unknown'}`,
        `region: ${process.env.AWS_REGION ?? 'unknown'}`,
      ];
      return { reply: lines.join('\n') };
    }

    case 'warroom': {
      const parts = rest.match(/^(\w+)(?:\s+(.*))?$/s);
      const sub = parts?.[1]?.toLowerCase() ?? '';
      const subRest = (parts?.[2] ?? '').trim();

      if (sub === 'create') {
        const title = subRest || 'War Room';
        try {
          const room = await createMeeting({ createdBy: chatId, title, participants: [] });
          return { reply: `War Room created!\nID: ${room.meetingId}\nTitle: ${room.title}\n\nUse /warroom say <message> to post.\nUse /warroom end to close.` };
        } catch (err) {
          return { reply: `Failed to create war room: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      if (sub === 'join' && subRest) {
        try {
          const room = await getMeeting(subRest);
          if (!room) return { reply: `War room ${subRest} not found.` };
          // Store active warroom id on the session for /warroom say
          const session = await getSession(agentId, chatId);
          return { reply: `Joined: ${room.title} (${room.status})\n${room.participants?.length ?? 0} participants\n\nUse /warroom say <message> to post.` };
        } catch {
          return { reply: 'Failed to join war room.' };
        }
      }

      if (sub === 'say' && subRest) {
        // Find the most recent active meeting created by this chat
        const { listMyMeetings } = await import('../lib/warroom/meetings-repo.js');
        const myRooms = await listMyMeetings(chatId, 5);
        const active = myRooms.find(r => r.status === 'active');
        if (!active) return { reply: 'No active war room. Use /warroom create first.' };
        try {
          const turn = await publishTurn(active.meetingId, chatId, 'user', subRest);
          return { reply: `[${active.title} #${turn.seq}] ${subRest}` };
        } catch (err) {
          return { reply: `Failed to post: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      if (sub === 'history') {
        const { listMyMeetings } = await import('../lib/warroom/meetings-repo.js');
        const myRooms = await listMyMeetings(chatId, 5);
        const target = subRest ? myRooms.find(r => r.meetingId === subRest) : myRooms.find(r => r.status === 'active');
        if (!target) return { reply: 'No war room found. Use /warroom create first.' };
        const history = await getHistory(target.meetingId, 0, 20);
        if (history.length === 0) return { reply: `${target.title}: no messages yet.` };
        const lines = history.map(t => `[${t.seq}] ${t.speaker}: ${t.content.slice(0, 120)}`);
        return { reply: `${target.title} (${history.length} turns):\n${lines.join('\n')}` };
      }

      if (sub === 'end') {
        const { listMyMeetings } = await import('../lib/warroom/meetings-repo.js');
        const myRooms = await listMyMeetings(chatId, 5);
        const active = myRooms.find(r => r.status === 'active');
        if (!active) return { reply: 'No active war room to end.' };
        await endMeeting(active.meetingId);
        return { reply: `War room "${active.title}" ended.` };
      }

      return {
        reply: [
          'War Room commands:',
          '  /warroom create [title] - create a new room',
          '  /warroom say <message> - post to active room',
          '  /warroom history - view recent messages',
          '  /warroom end - close active room',
          '',
          'Dashboard: /dashboard/warroom',
        ].join('\n'),
      };
    }

    case 'agents':
      return {
        reply:
          `Available agents: ${known.join(', ')}.\n` +
          "Talk to one with '/agent <id> message' or '@<id> message'.",
      };

    case 'agent': {
      if (!rest) {
        return { reply: `Available agents: ${known.join(', ')}. Usage: /agent <id> [message]` };
      }
      const parts = rest.match(/^(\w+)(?:\s+(.*))?$/s);
      if (!parts || !known.includes(parts[1].toLowerCase())) {
        return { reply: `Unknown agent '${parts?.[1] ?? rest}'. Available: ${known.join(', ')}` };
      }
      const targetAgent = parts[1].toLowerCase();
      const remainder = (parts[2] ?? '').trim();
      if (!remainder) {
        return { reply: `Switched to ${targetAgent}. Send a message.` };
      }
      return {
        reply: '',
        forwardedAgentId: targetAgent,
        forwardedText: remainder,
      };
    }
  }

  // Unknown slash command. If the first segment matches an agent id,
  // treat it as an agent prefix (already handled by the picker too).
  if (known.includes(cmd)) {
    return {
      reply: '',
      forwardedAgentId: cmd,
      forwardedText: rest,
    };
  }
  return null; // let the agent see it; some users send /vibes etc as part of normal chat
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
