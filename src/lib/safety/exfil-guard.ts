/**
 * Exfil guard - scans text payloads for sensitive data patterns.
 *
 * Processes text in 64KB chunks with 1KB overlap to handle patterns
 * that span chunk boundaries. Total payload cap: 10MB. Per-pattern
 * timeout: 50ms (auto-disables runaway patterns).
 */

import { isKillSwitchActive } from '../state/kill-switches-repo.js';
import { writeAudit } from '../audit/audit-writer.js';
import { logger } from '../../observability/logger.js';
import { BUILTIN_PATTERNS, type ExfilPattern } from './exfil-patterns.js';

const CHUNK_SIZE = 64 * 1024;
const OVERLAP = 1024;
const MAX_PAYLOAD = 10 * 1024 * 1024;
const PATTERN_TIMEOUT_MS = 50;

let activePatterns: ExfilPattern[] = [...BUILTIN_PATTERNS.filter((p) => p.enabled)];
const disabledPatterns = new Set<string>();

export interface ExfilScanResult {
  blocked: boolean;
  matches: Array<{
    patternId: string;
    patternName: string;
    severity: 'block' | 'warn';
    snippet: string;
  }>;
  scannedBytes: number;
  truncated: boolean;
}

function compilePattern(pattern: ExfilPattern): RegExp | null {
  try {
    return new RegExp(pattern.regex, 'gi');
  } catch {
    logger.warn({ patternId: pattern.id }, 'exfil: invalid pattern regex');
    return null;
  }
}

function scanChunk(
  chunk: string,
  patterns: Array<{ pattern: ExfilPattern; compiled: RegExp }>,
): ExfilScanResult['matches'] {
  const matches: ExfilScanResult['matches'] = [];
  for (const { pattern, compiled } of patterns) {
    if (disabledPatterns.has(pattern.id)) continue;
    compiled.lastIndex = 0;
    const t0 = Date.now();
    let match: RegExpExecArray | null;
    while ((match = compiled.exec(chunk)) !== null) {
      if (Date.now() - t0 > PATTERN_TIMEOUT_MS) {
        logger.warn({ patternId: pattern.id }, 'exfil: pattern timed out, auto-disabling');
        disabledPatterns.add(pattern.id);
        void writeAudit({
          action: 'exfil_pattern_auto_disabled',
          detail: { patternId: pattern.id, reason: 'timeout' },
          result: 'ok',
        });
        break;
      }
      const snippet = match[0].slice(0, 20) + (match[0].length > 20 ? '...' : '');
      matches.push({
        patternId: pattern.id,
        patternName: pattern.name,
        severity: pattern.severity,
        snippet,
      });
    }
  }
  return matches;
}

export async function scanForExfil(text: string): Promise<ExfilScanResult> {
  const guardDisabled = await isKillSwitchActive('exfil_guard_disabled').catch(() => ({
    active: false,
  }));
  if (guardDisabled.active) {
    return { blocked: false, matches: [], scannedBytes: 0, truncated: false };
  }

  const truncated = text.length > MAX_PAYLOAD;
  const payload = truncated ? text.slice(0, MAX_PAYLOAD) : text;

  const compiledPatterns = activePatterns
    .filter((p) => !disabledPatterns.has(p.id))
    .map((pattern) => ({ pattern, compiled: compilePattern(pattern) }))
    .filter((p): p is { pattern: ExfilPattern; compiled: RegExp } => p.compiled !== null);

  const allMatches: ExfilScanResult['matches'] = [];

  for (let offset = 0; offset < payload.length; offset += CHUNK_SIZE - OVERLAP) {
    const chunk = payload.slice(offset, offset + CHUNK_SIZE);
    const chunkMatches = scanChunk(chunk, compiledPatterns);
    allMatches.push(...chunkMatches);
  }

  const uniqueMatches = allMatches.filter(
    (m, i, arr) => arr.findIndex((a) => a.patternId === m.patternId && a.snippet === m.snippet) === i,
  );

  const blocked = uniqueMatches.some((m) => m.severity === 'block');

  if (blocked) {
    void writeAudit({
      action: 'exfil_blocked',
      detail: {
        matchCount: uniqueMatches.length,
        patterns: uniqueMatches.map((m) => m.patternId),
      },
      result: 'blocked',
    });
  }

  return {
    blocked,
    matches: uniqueMatches,
    scannedBytes: payload.length,
    truncated,
  };
}

export function redactMatches(text: string, patterns?: ExfilPattern[]): string {
  const pats = (patterns ?? activePatterns).filter((p) => !disabledPatterns.has(p.id));
  let result = text;
  for (const pattern of pats) {
    const compiled = compilePattern(pattern);
    if (!compiled) continue;
    result = result.replace(compiled, '[REDACTED]');
  }
  return result;
}

export function getActivePatterns(): ExfilPattern[] {
  return activePatterns.filter((p) => !disabledPatterns.has(p.id));
}

export function reloadPatterns(patterns: ExfilPattern[]): void {
  activePatterns = patterns;
  disabledPatterns.clear();
}
