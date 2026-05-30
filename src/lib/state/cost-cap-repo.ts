/**
 * Daily cost cap — the effective USD cap for Bedrock spend in a day.
 *
 * The cap is an overlay: an operator can set a runtime value in the
 * 'claudeclaw-runtime-config' table (category 'cost', key 'daily_cap_usd')
 * that any task picks up within the runtime-config 30s cache TTL. When no
 * runtime value is set we fall back to the env/tier default
 * CCE_DAILY_COST_CAP_USD (and a hard-coded 50 if even that is unset).
 *
 * getEffectiveCostCap() is fail-open by construction: runtime-config-repo
 * returns undefined on a DDB blip, so we transparently fall back to the env
 * default rather than bricking the cost-cap gate.
 */

import { getConfig, setConfig } from './runtime-config-repo.js';
import { publishInvalidation } from '../config/invalidation-publisher.js';

const CONFIG_CATEGORY = 'cost';
const CONFIG_KEY = 'daily_cap_usd';
const DEFAULT_CAP_USD = 50;

/** Env/tier default cap. Hard-coded fallback when the env var is unset or junk. */
function envDefaultCap(): number {
  const raw = Number(process.env.CCE_DAILY_COST_CAP_USD ?? String(DEFAULT_CAP_USD));
  return Number.isFinite(raw) ? raw : DEFAULT_CAP_USD;
}

/**
 * Effective daily cost cap in USD. Prefers the runtime-config override and
 * falls back to the env/tier default. A non-numeric runtime value is ignored
 * in favor of the env default so a bad write can never disable the cap.
 */
export async function getEffectiveCostCap(): Promise<number> {
  const override = await getConfig(CONFIG_CATEGORY, CONFIG_KEY);
  if (override !== undefined) {
    const parsed = Number(override);
    if (Number.isFinite(parsed)) return parsed;
  }
  return envDefaultCap();
}

/**
 * Persist a new daily cost cap. Writes through runtime-config-repo, which
 * invalidates the writer's local cache so the new cap is visible immediately
 * to this task and propagates to other tasks within the 30s cache TTL.
 */
export async function setDailyCostCap(
  usd: number,
  opts: { updatedBy: string },
): Promise<void> {
  await setConfig(CONFIG_CATEGORY, CONFIG_KEY, String(usd), { updatedBy: opts.updatedBy });
  // Best-effort SNS fanout so peer tasks drop the cost-cap-derived cache fast.
  // setConfig already publishes a 'runtime_config' message; this 'cost_cap'
  // signal lets a listener target the cap specifically. Never throws.
  void publishInvalidation('cost_cap');
}
