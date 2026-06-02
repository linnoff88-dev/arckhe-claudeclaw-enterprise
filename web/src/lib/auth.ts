import { signal } from '@preact/signals';
import { api } from './api';

export type Role = 'viewer' | 'operator' | 'admin';

// Mirror of the backend role matrix (src/adapters/dashboard/handler.ts:130).
// Higher number = more privilege.
export const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

const ROLE_KEY = 'cce_role';
const LABEL_KEY = 'cce_label';

function readCachedRole(): Role | null {
  try {
    const v = localStorage.getItem(ROLE_KEY);
    return v === 'viewer' || v === 'operator' || v === 'admin' ? v : null;
  } catch {
    return null;
  }
}

// Hydrate optimistically from the last-known role so a HARD REFRESH doesn't
// flash the role-gated nav items (e.g. Cost, Security) in a moment after
// /whoami resolves. Without this the signal starts null, the sidebar treats
// that as viewer, and operator/admin tabs pop in once whoami returns.
// The backend authorizes every route regardless, so this only affects what
// the nav SHOWS, never what the token can actually do.
export const currentRole = signal<Role | null>(readCachedRole());
export const currentLabel = signal<string | null>(
  (() => {
    try {
      return localStorage.getItem(LABEL_KEY);
    } catch {
      return null;
    }
  })(),
);

/**
 * Fetch the caller's role from the backend once after login. The backend is
 * the real authority (every route re-checks the role); this just lets the UI
 * hide controls the token can't use instead of showing them and 403ing. The
 * resolved role is cached so the next hard refresh hydrates without a flash.
 */
export async function loadRole(): Promise<void> {
  try {
    const who = await api.get<{ role: Role; label: string | null }>('/whoami');
    currentRole.value = who.role;
    currentLabel.value = who.label;
    try {
      localStorage.setItem(ROLE_KEY, who.role);
      if (who.label) localStorage.setItem(LABEL_KEY, who.label);
      else localStorage.removeItem(LABEL_KEY);
    } catch {
      // localStorage unavailable (private mode/quota) — caching is best-effort.
    }
  } catch {
    // request() already handles 401 by clearing the token and reloading. For
    // any other failure, keep the last-known (cached) role if we have one, and
    // otherwise fail closed to the lowest privilege so a transient error never
    // reveals a privileged surface on a first-ever load.
    currentRole.value = currentRole.value ?? 'viewer';
  }
}

export function hasRole(need: Role): boolean {
  const r = currentRole.value;
  if (r === null) return false;
  return ROLE_RANK[r] >= ROLE_RANK[need];
}
