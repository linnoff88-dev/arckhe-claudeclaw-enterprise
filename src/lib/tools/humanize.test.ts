import { describe, it, expect } from 'vitest';
import { humanizeToolName } from './humanize.js';

describe('humanizeToolName', () => {
  it('de-mangles builtin tool names', () => {
    expect(humanizeToolName('web_search')).toBe('web search');
    expect(humanizeToolName('')).toBe('a tool');
  });

  it('labels vendor MCP tools with the server and strips the vendor re-prefix', () => {
    expect(humanizeToolName('mcp__slack__slack_search_public')).toBe('Slack: search public');
    expect(humanizeToolName('mcp__slack__slack_read_channel')).toBe('Slack: read channel');
  });

  it('strips AgentCore target prefixes', () => {
    expect(humanizeToolName('mcp__aws-gateway__demo-tools___get_weather')).toBe(
      'Aws gateway: get weather',
    );
  });
});
