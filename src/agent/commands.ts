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
import { pickDefaultModel } from '../lib/bedrock/models.js';

export interface CommandResult {
  reply: string;
  /** If the command rerouted the message to an agent, the cleaned text. */
  forwardedText?: string;
  /** Agent the message should be forwarded to (e.g., after /agent ops hi). */
  forwardedAgentId?: string;
}

const HELP_TEXT = [
  '/newchat — start a fresh conversation (wipes history for this chat)',
  '/model <id> — set the Bedrock model for this chat (e.g., us.anthropic.claude-sonnet-4-6)',
  '/model — show the current model',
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
      if (!rest) {
        const current = session?.modelOverride ?? pickDefaultModel(process.env);
        return { reply: `Current model: ${current}` };
      }
      if (rest === 'reset' || rest === 'default') {
        await setModelOverride(agentId, chatId, null);
        return { reply: `Model override cleared. Using default: ${pickDefaultModel(process.env)}` };
      }
      await setModelOverride(agentId, chatId, rest);
      return { reply: `Model set to: ${rest}. Next message will use it.` };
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
