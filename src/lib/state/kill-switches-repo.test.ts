import { describe, it, expect } from 'vitest';
import { ALL_KILL_SWITCHES, type KillSwitchName } from './kill-switches-repo.js';

describe('kill switches inventory', () => {
  it('exports all 19 named switches (13 core + 5 v3 add-ons + document_gen_disabled)', () => {
    expect(ALL_KILL_SWITCHES.length).toBe(19);
  });

  it('includes document_gen_disabled (C1)', () => {
    expect(ALL_KILL_SWITCHES).toContain('document_gen_disabled');
  });

  it('includes the 5 v3 add-on switches', () => {
    const addonSwitches: KillSwitchName[] = [
      'image_gen_disabled',
      'tts_disabled',
      'email_send_disabled',
      'web_search_disabled',
      'pii_redaction_enabled',
    ];
    for (const s of addonSwitches) {
      expect(ALL_KILL_SWITCHES).toContain(s);
    }
  });

  it('preserves the v1 core switches', () => {
    const core: KillSwitchName[] = [
      'bedrock_global',
      'tool_use',
      'memory_writes',
      'telegram_posting',
      'slack_posting',
    ];
    for (const s of core) {
      expect(ALL_KILL_SWITCHES).toContain(s);
    }
  });

  it('has no duplicates', () => {
    expect(new Set(ALL_KILL_SWITCHES).size).toBe(ALL_KILL_SWITCHES.length);
  });
});
