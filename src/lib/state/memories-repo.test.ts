import { describe, it, expect, vi, beforeEach } from 'vitest';

const send = vi.fn();
vi.mock('./ddb.js', () => ({ ddb: () => ({ send }) }));
vi.mock('../../observability/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { listMemoriesForAgent } from './memories-repo.js';

beforeEach(() => {
  send.mockReset();
});

describe('listMemoriesForAgent', () => {
  it('queries the agent partition for all chats and returns newest-first', async () => {
    send.mockResolvedValue({
      Items: [
        { id: 'a', chatId: 'chat-1', content: 'older', tags: [], importance: 50, source: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'b', chatId: 'chat-2', content: 'newer', tags: [], importance: 50, source: 'user', createdAt: '2026-06-01T00:00:00.000Z' },
      ],
    });

    const out = await listMemoriesForAgent('main', 50);

    // Query is scoped to the agent partition with a chat-agnostic MEM# prefix.
    const input = send.mock.calls[0][0].input;
    expect(input.KeyConditionExpression).toContain('begins_with(SK, :sk)');
    expect(input.ExpressionAttributeValues[':pk']).toBe('AGENT#main');
    expect(input.ExpressionAttributeValues[':sk']).toBe('MEM#');

    // Re-sorted newest-first by createdAt regardless of chat ordering.
    expect(out.map((m) => m.id)).toEqual(['b', 'a']);
    expect(out[0].agentId).toBe('main');
  });

  it('returns an empty list when no memories exist', async () => {
    send.mockResolvedValue({ Items: [] });
    const out = await listMemoriesForAgent('quiet-agent');
    expect(out).toEqual([]);
  });
});
