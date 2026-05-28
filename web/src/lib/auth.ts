import { signal } from '@preact/signals';
import { api } from './api';

export type Role = 'viewer' | 'operator' | 'admin';

// Mirror of the backend role matrix (src/adapters/dashboard/handler.ts:130).
// Higher number = more privilege.
export const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 };

// null = not yet loaded. Components read these as signals so the UI updates
// once /whoami resolves.
export const currentRole = signal<Role | null>(null);
export const currentLabel = signal<string | null>(null);

/**
 * Fetch the caller's role from the backend once after login. The backend is
 * the real authority (every route re-checks the role); this just lets the UI
 * hide controls the token can't use instead of showing them and 403ing.
 */
export async function loadRole(): Promise<void> {
  try {
    const who = await api.get<{ role: Role; label: string | null }>('/whoami');
    currentRole.value = who.role;
    currentLabel.value = who.label;
  } catch {
    // request() already handles 401 by clearing the token and reloading. For
    // any other failure, fail closed: assume the lowest privilege so we never
    // reveal a privileged surface on a transient error.
    currentRole.value = currentRole.value ?? 'viewer';
  }
}

export function hasRole(need: Role): boolean {
  const r = currentRole.value;
  if (r === null) return false;
  return ROLE_RANK[r] >= ROLE_RANK[need];
}
