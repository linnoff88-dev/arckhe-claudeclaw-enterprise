import { describe, it, expect } from 'vitest';
import { ALL_KILL_SWITCHES, type KillSwitchName } from './kill-switches-repo.js';

describe('kill switches inventory', () => {
  it('exports all 33 named switches (19 pre-v5.6 + 14 v5.6)', () => {
    expect(ALL_KILL_SWITCHES.length).toBe(33);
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

  it('includes all v5.6 switches', () => {
    const v56: KillSwitchName[] = [
      'memory_consolidation_disabled',
      'memory_context_v2_disabled',
      'exfil_guard_disabled',
      'exfil_custom_patterns_disabled',
      'warroom_disabled',
      'warroom_router_disabled',
      'warroom_intervention_disabled',
      'hooks_disabled',
      'skills_disabled',
      'extension_deployer_disabled',
      'chaos_bedrock_throttle_opus',
      'chaos_bedrock_throttle_sonnet',
      'chaos_bedrock_throttle_haiku',
      'chaos_secrets_throttle',
    ];
    for (const s of v56) {
      expect(ALL_KILL_SWITCHES).toContain(s);
    }
  });

  it('has no duplicates', () => {
    expect(new Set(ALL_KILL_SWITCHES).size).toBe(ALL_KILL_SWITCHES.length);
  });
});
