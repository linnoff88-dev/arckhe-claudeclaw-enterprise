import { describe, it, expect } from 'vitest';
import { parseMentions } from './orchestrator.js';

describe('parseMentions (War Room @mention targeting)', () => {
  const room = ['main', 'ops', 'research'];

  it('returns [] when no agent is tagged (everyone answers)', () => {
    expect(parseMentions('what is the rollback plan?', room)).toEqual([]);
  });

  it('matches a single tagged participant', () => {
    expect(parseMentions('@ops what is the deploy plan?', room)).toEqual(['ops']);
  });

  it('matches multiple tags, returned in participant order', () => {
    expect(parseMentions('hey @research and @ops thoughts?', room)).toEqual(['ops', 'research']);
  });

  it('@all / @everyone / @room target the whole room', () => {
    expect(parseMentions('@everyone status check', room)).toEqual(room);
    expect(parseMentions('@all status', room)).toEqual(room);
    expect(parseMentions('@room ship it?', room)).toEqual(room);
  });

  it('ignores tags for agents that are not in the room', () => {
    expect(parseMentions('@billing where are you', room)).toEqual([]);
  });

  it('is case-insensitive', () => {
    expect(parseMentions('@OPS hi', room)).toEqual(['ops']);
  });

  it('does not match an @ glued to a word (e.g. an email address)', () => {
    expect(parseMentions('mail it to ops@example.com', room)).toEqual([]);
    expect(parseMentions('handle user@research', room)).toEqual([]);
  });

  it('is word-bounded so a longer id is not matched by a shorter tag', () => {
    expect(parseMentions('@research please', ['ops', 'research'])).toEqual(['research']);
  });

  it('handles empty input', () => {
    expect(parseMentions('', room)).toEqual([]);
  });
});
