import { describe, it, expect } from 'vitest';
import type { AuditEvent } from './audit-writer.js';

// Compile-time + shape tests on the AuditEvent discriminator. These
// catch type regressions when someone adds a new action without
// extending the union.

describe('AuditEvent action union', () => {
  it('accepts every shipped action variant', () => {
    const events: AuditEvent[] = [
      { action: 'agent_turn', agentId: 'main' },
      { action: 'tool_invoke', toolName: 'x' },
      { action: 'memory_add' },
      { action: 'memory_forget' },
      { action: 'kill_switch_set' },
      { action: 'kill_switch_blocked' },
      { action: 'media_upload', surface: 'telegram' },
      { action: 'data_purged', chatId: 'a' },
      { action: 'canary_fired', latencyMs: 100 },
      { action: 'agent_file_edited', agentId: 'main' },
    ];
    expect(events.length).toBe(10);
  });

  it('carries userId as top-level field', () => {
    const e: AuditEvent = {
      action: 'agent_turn',
      agentId: 'main',
      userId: 'U12345',
    };
    expect(e.userId).toBe('U12345');
  });
});
