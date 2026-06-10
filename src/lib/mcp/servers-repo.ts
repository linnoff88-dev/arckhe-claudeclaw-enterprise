/**
 * MCP server registry, stored as one JSON value in runtime-config
 * (category 'mcp', key 'servers'). Reuses that repo's 30s cache + SNS
 * invalidation, so a dashboard edit reaches all tasks within seconds and no
 * redeploy is ever needed — same operational story as channel connections.
 */

import { getConfig, setConfig } from '../state/runtime-config-repo.js';
import { logger } from '../../observability/logger.js';
import type { McpServerConfig } from './types.js';

const CATEGORY = 'mcp';
const KEY = 'servers';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function sanitize(raw: unknown): McpServerConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null;
  if (typeof r.url !== 'string' || !/^https:\/\//.test(r.url)) return null;
  const auth = r.auth === 'iam' || r.auth === 'bearer' || r.auth === 'none' ? r.auth : null;
  if (!auth) return null;
  return {
    id: r.id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : r.id,
    url: r.url,
    auth,
    ...(auth === 'bearer' && typeof r.bearerToken === 'string'
      ? { bearerToken: r.bearerToken }
      : {}),
    enabled: r.enabled !== false,
    agents: Array.isArray(r.agents) ? r.agents.filter((a): a is string => typeof a === 'string') : [],
  };
}

/** All configured MCP servers (invalid entries dropped, never throws). */
export async function listMcpServers(): Promise<McpServerConfig[]> {
  const raw = await getConfig(CATEGORY, KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitize).filter((s): s is McpServerConfig => s !== null);
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'mcp servers config unparseable — treating as empty',
    );
    return [];
  }
}

/** Enabled servers whose agent allowlist admits this agent. */
export async function mcpServersForAgent(agentId: string): Promise<McpServerConfig[]> {
  const all = await listMcpServers();
  return all.filter((s) => s.enabled && (s.agents.length === 0 || s.agents.includes(agentId)));
}

/** Replace the full server list (dashboard writes go through here). */
export async function saveMcpServers(
  servers: McpServerConfig[],
  updatedBy: string,
): Promise<McpServerConfig[]> {
  const clean = servers.map(sanitize).filter((s): s is McpServerConfig => s !== null);
  const ids = new Set<string>();
  for (const s of clean) {
    if (ids.has(s.id)) throw new Error(`duplicate MCP server id: ${s.id}`);
    ids.add(s.id);
  }
  await setConfig(CATEGORY, KEY, JSON.stringify(clean), { updatedBy });
  return clean;
}
