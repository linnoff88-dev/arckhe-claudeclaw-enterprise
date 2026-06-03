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
  setWarroomMode,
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
import { parseMentions } from '../lib/warroom/orchestrator.js';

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
  '/warroom [title] — start a war room (messages auto-route until /endroom)',
  '/endroom — leave war room and return to normal chat',
  '/agents — list available agents',
  '/agent <id> [message] — talk to a specific agent',
  '/dashboard — get the dashboard URL',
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
      // Participants: any @agents tagged in the command, otherwise all known
      // agents (capped). An empty room can't respond, so it always gets agents.
      const tagged = parseMentions(rest, known);
      const participants = tagged.length ? tagged : known.slice(0, 5);
      const title = rest.replace(/(?:^|\s)@[\w-]+/g, '').trim() || 'War Room';
      try {
        const room = await createMeeting({ createdBy: chatId, title, participants });
        await setWarroomMode(agentId, chatId, room.meetingId);
        return {
          reply:
            `War Room started: ${room.title}\n` +
            `Participants: ${participants.join(', ')}\n\n` +
            `Every message goes to the room and all of them weigh in. Tag one with @id (e.g. "@${participants[0] ?? 'ops'} ...") to ask just that agent. Type /endroom to leave.`,
        };
      } catch (err) {
        return { reply: `Failed to create war room: ${err instanceof Error ? err.message : String(err)}` };
      }
    }

    case 'endroom': {
      const session = await getSession(agentId, chatId);
      if (!session?.activeWarroomId) {
        return { reply: 'No active war room.' };
      }
      const room = await getMeeting(session.activeWarroomId);
      if (room?.status === 'active') await endMeeting(session.activeWarroomId);
      await setWarroomMode(agentId, chatId, null);
      return { reply: `Left war room${room ? `: ${room.title}` : ''}. Back to normal chat.` };
    }

    case 'dashboard': {
      const host = process.env.CCE_DASHBOARD_URL ?? process.env.CCE_TUNNEL_DOMAIN;
      if (host) {
        return { reply: `Dashboard: https://${host}/dashboard` };
      }
      return { reply: 'Dashboard is available at /dashboard on the ALB. Set CCE_DASHBOARD_URL or CCE_TUNNEL_DOMAIN to get a direct link.' };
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
