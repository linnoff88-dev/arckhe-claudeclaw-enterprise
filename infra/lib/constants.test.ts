import { describe, it, expect } from 'vitest';
import { TIERS, bucketName } from './constants.js';

describe('tier defaults', () => {
  it('has all four tiers defined', () => {
    expect(TIERS[0].label).toBe('Hobby');
    expect(TIERS[1].label).toBe('Standard');
    expect(TIERS[2].label).toBe('Pro');
    expect(TIERS[3].label).toBe('Enterprise');
  });

  it('escalates resources monotonically (sizing only increases)', () => {
    for (let t = 0; t < 3; t++) {
      expect(TIERS[(t + 1) as 1 | 2 | 3].fargateMaxTasks).toBeGreaterThanOrEqual(
        TIERS[t as 0 | 1 | 2].fargateMaxTasks,
      );
      expect(TIERS[(t + 1) as 1 | 2 | 3].logRetentionDays).toBeGreaterThanOrEqual(
        TIERS[t as 0 | 1 | 2].logRetentionDays,
      );
      expect(TIERS[(t + 1) as 1 | 2 | 3].dailyCostCapDefaultUsd).toBeGreaterThanOrEqual(
        TIERS[t as 0 | 1 | 2].dailyCostCapDefaultUsd,
      );
    }
  });

  it('only T0 ships with 1 NAT gateway', () => {
    expect(TIERS[0].natGatewayCount).toBe(1);
    // T1/T2/T3 all run 2 NATs across 2 AZs. Going to 3 NATs requires
    // a 3-AZ VPC, which the existing /16 layout can't accommodate
    // in-place; capped to keep upgrades non-destructive.
    expect(TIERS[1].natGatewayCount).toBe(2);
    expect(TIERS[2].natGatewayCount).toBe(2);
    expect(TIERS[3].natGatewayCount).toBe(2);
  });

  it('WAF and X-Ray only kick in at T2+', () => {
    expect(TIERS[0].wafEnabled).toBe(false);
    expect(TIERS[1].wafEnabled).toBe(false);
    expect(TIERS[2].wafEnabled).toBe(true);
    expect(TIERS[3].wafEnabled).toBe(true);
    expect(TIERS[0].xrayEnabled).toBe(false);
    expect(TIERS[1].xrayEnabled).toBe(false);
    expect(TIERS[2].xrayEnabled).toBe(true);
    expect(TIERS[3].xrayEnabled).toBe(true);
  });

  it('only T3 ships with CloudFront', () => {
    expect(TIERS[3].cloudFrontEnabled).toBe(true);
    for (const t of [0, 1, 2] as const) {
      expect(TIERS[t].cloudFrontEnabled).toBe(false);
    }
  });
});

describe('bucketName', () => {
  it('appends account and region', () => {
    expect(bucketName('claudeclaw-raw', '123', 'us-east-1')).toBe(
      'claudeclaw-raw-123-us-east-1',
    );
  });
});
