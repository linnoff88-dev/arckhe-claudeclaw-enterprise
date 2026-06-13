/**
 * Turn raw tool names into display copy for live status messages.
 *
 *   web_search                                  -> "Searching the web"? No —
 *   we don't hand-map every tool; the generic rule just de-mangles:
 *   web_search                                  -> "web search"
 *   mcp__slack__slack_search_public             -> "Slack: search public"
 *   mcp__aws-gateway__demo-tools___get_weather  -> "aws gateway: get weather"
 */

import { MCP_TOOL_PREFIX } from '../mcp/mcp-tools.js';

/** Hand-mapped names where the de-mangled form reads poorly in live status. */
const SPECIAL: Record<string, string> = {
  ask_agent: 'Asking another agent',
};

export function humanizeToolName(raw: string): string {
  if (!raw) return 'a tool';
  if (SPECIAL[raw]) return SPECIAL[raw];
  if (raw.startsWith(MCP_TOOL_PREFIX)) {
    const rest = raw.slice(MCP_TOOL_PREFIX.length);
    const sep = rest.indexOf('__');
    if (sep > 0) {
      const server = rest.slice(0, sep).replace(/[_-]+/g, ' ').trim();
      // AgentCore gateways embed the target name as "<target>___<tool>";
      // vendors often re-prefix their own name ("slack_search_public").
      let tool = rest.slice(sep + 2);
      const targetSep = tool.lastIndexOf('___');
      if (targetSep >= 0) tool = tool.slice(targetSep + 3);
      const serverFirstWord = server.split(' ')[0] ?? '';
      if (serverFirstWord && tool.toLowerCase().startsWith(`${serverFirstWord.toLowerCase()}_`)) {
        tool = tool.slice(serverFirstWord.length + 1);
      }
      const serverLabel = server.charAt(0).toUpperCase() + server.slice(1);
      return `${serverLabel}: ${tool.replace(/[_-]+/g, ' ').trim()}`;
    }
  }
  return raw.replace(/[_-]+/g, ' ').trim();
}
