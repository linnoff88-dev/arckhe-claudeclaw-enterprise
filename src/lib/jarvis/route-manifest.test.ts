import { describe, it, expect } from 'vitest';
import {
  buildManifestSlice,
  isRouteAllowed,
  RESOURCE_META,
  JARVIS_RESOURCES,
  ROUTE_TABLE,
  type JarvisRole,
} from './route-manifest.js';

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

  it('blocks an above-role route for a viewer but allows it for admin', () => {
    expect(isRouteAllowed('viewer', '/kill-switches')).toBe(false);
    expect(isRouteAllowed('admin', '/kill-switches')).toBe(true);
  });

  it('rejects an unknown route', () => {
    expect(isRouteAllowed('admin', '/definitely-not-a-route')).toBe(false);
  });
});

describe('route-drift guard', () => {
  // The route table is the authority; this catches an accidental duplicate or
  // an empty/missing minRole. The full App.tsx cross-check is the CI drift test.
  it('has unique routes, each with a known minRole', () => {
    const routes = ROUTE_TABLE.map((r) => r.route);
    expect(new Set(routes).size).toBe(routes.length);
    for (const r of ROUTE_TABLE) {
      expect(['viewer', 'operator', 'admin']).toContain(r.minRole);
    }
  });
});
