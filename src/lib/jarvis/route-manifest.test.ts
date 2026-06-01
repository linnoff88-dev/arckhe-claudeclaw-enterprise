import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildManifestSlice,
  isRouteAllowed,
  resolveRoute,
  RESOURCE_META,
  JARVIS_RESOURCES,
  ROUTE_TABLE,
  type JarvisRole,
} from './route-manifest.js';

describe('resolveRoute (fuzzy navigate target)', () => {
  it('resolves labels, paths, and near-misses to the allowed route', () => {
    expect(resolveRoute('admin', 'Memories')).toBe('/memories');
    expect(resolveRoute('admin', 'memories')).toBe('/memories');
    expect(resolveRoute('admin', '/memories')).toBe('/memories');
    expect(resolveRoute('admin', 'memory')).toBe('/memories');
    expect(resolveRoute('admin', 'overview')).toBe('/');
    expect(resolveRoute('admin', 'audit log')).toBe('/audit');
  });
  it('returns null for a gross mishearing rather than guessing wrong', () => {
    expect(resolveRoute('admin', 'knowledge')).toBeNull();
    expect(resolveRoute('admin', '')).toBeNull();
  });
  it('does not resolve an above-role route for a viewer', () => {
    expect(resolveRoute('viewer', 'kill switches')).toBeNull();
  });
});

describe('route-manifest — canonical resource matrix (Reference Contracts C)', () => {
  it('gates every launch resource at viewer EXCEPT audit (operator)', () => {
    for (const res of JARVIS_RESOURCES) {
      const expected = res === 'audit' ? 'operator' : 'viewer';
      expect(RESOURCE_META[res].minRole).toBe(expected);
    }
  });

  it('excludes tokens, config, and export entirely', () => {
    for (const excluded of ['tokens', 'config', 'export', 'inbox']) {
      expect(JARVIS_RESOURCES).not.toContain(excluded);
    }
  });

  it('keeps the exact 17-resource launch set', () => {
    expect(JARVIS_RESOURCES).toHaveLength(17);
    expect(JARVIS_RESOURCES).toContain('agent_health_single');
  });
});

describe('buildManifestSlice — role filtering', () => {
  it('hides audit from a viewer, shows it to an operator', () => {
    const viewer = buildManifestSlice('viewer').resources.map((r) => r.resource);
    const operator = buildManifestSlice('operator').resources.map((r) => r.resource);
    expect(viewer).not.toContain('audit');
    expect(operator).toContain('audit');
  });

  it('filters routes by role and always includes /jarvis', () => {
    const viewerRoutes = buildManifestSlice('viewer').routes.map((r) => r.route);
    expect(viewerRoutes).toContain('/jarvis');
    expect(viewerRoutes).toContain('/agents');
    expect(viewerRoutes).not.toContain('/kill-switches');

    const adminRoutes = buildManifestSlice('admin').routes.map((r) => r.route);
    expect(adminRoutes).toContain('/kill-switches');
  });

  it('never lists a higher-role resource for a lower role', () => {
    const roles: JarvisRole[] = ['viewer', 'operator', 'admin'];
    for (const role of roles) {
      for (const r of buildManifestSlice(role).resources) {
        expect(['viewer', 'operator', 'admin']).toContain(r.minRole);
      }
    }
  });
});

describe('isRouteAllowed', () => {
  it('allows exact + dynamic-child routes for the role', () => {
    expect(isRouteAllowed('viewer', '/agents')).toBe(true);
    expect(isRouteAllowed('viewer', '/agents/main')).toBe(true);
    expect(isRouteAllowed('viewer', '/jarvis')).toBe(true);
  });

  it('rejects path-traversal that would land above the role after normalization', () => {
    expect(isRouteAllowed('viewer', '/settings/../kill-switches')).toBe(false);
    expect(isRouteAllowed('viewer', '/agents/../dlp')).toBe(false);
  });

  it('blocks an above-role route for a viewer but allows it for admin', () => {
    expect(isRouteAllowed('viewer', '/kill-switches')).toBe(false);
    expect(isRouteAllowed('admin', '/kill-switches')).toBe(true);
  });

  it('rejects an unknown route', () => {
    expect(isRouteAllowed('admin', '/definitely-not-a-route')).toBe(false);
  });
});

describe('route-drift guard', () => {
  it('has unique routes, each with a known minRole', () => {
    const routes = ROUTE_TABLE.map((r) => r.route);
    expect(new Set(routes).size).toBe(routes.length);
    for (const r of ROUTE_TABLE) {
      expect(['viewer', 'operator', 'admin']).toContain(r.minRole);
    }
  });

  // Reference Contracts C: the manifest MUST match the live App.tsx route table.
  // An engineer who adds/regates a route in App.tsx without updating ROUTE_TABLE
  // would otherwise silently drift the Jarvis authorization surface (R8).
  it('matches the live web/src/App.tsx route table (paths + minRole)', () => {
    const appPath = join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      '..',
      'web',
      'src',
      'App.tsx',
    );
    const app = readFileSync(appPath, 'utf8');
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Static routes in App.tsx (exclude the `:param` detail routes and the
    // path-less NotFound catch-all).
    const appPaths = [...app.matchAll(/<Route\s+path="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((p) => !p.includes(':'));

    expect(new Set(ROUTE_TABLE.map((r) => r.route))).toEqual(new Set(appPaths));

    // minRole drift: App.tsx encodes it via a <RequireRole need="…"> wrapper.
    for (const r of ROUTE_TABLE) {
      const wrapped = new RegExp(`path="${escape(r.route)}"><RequireRole need="(\\w+)"`);
      const m = app.match(wrapped);
      const appRole = m ? m[1] : 'viewer';
      expect(appRole, `minRole drift on ${r.route}`).toBe(r.minRole);
    }
  });
});
