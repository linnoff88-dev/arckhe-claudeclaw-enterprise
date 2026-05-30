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
  if (override !== undefined && override.trim() !== '') {
    const parsed = Number(override);
    // A non-numeric or non-positive override is ignored in favor of the env
    // default. Without the trim()/> 0 guard an empty string would slip through
    // (Number('') === 0, which is finite), silently pinning the cap to 0 and
    // bricking all spend the moment the cost_cap_per_day switch is on. A bad
    // write can never disable the cap; use the bedrock_global switch to stop
    // spend intentionally.
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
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
  // setConfig already publishes a 'runtime_config' invalidation, which clears
  // the whole runtime-config cache on peers (the cost cap lives in it). No
  // separate 'cost_cap' publish is needed; a second message would be pure
  // overhead doing a strict subset of the same work.
  await setConfig(CONFIG_CATEGORY, CONFIG_KEY, String(usd), { updatedBy: opts.updatedBy });
}
