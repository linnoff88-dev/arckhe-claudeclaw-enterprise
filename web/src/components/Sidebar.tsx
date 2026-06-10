import { signal } from '@preact/signals';
import { Link, useLocation } from 'wouter-preact';
import { ComponentChildren } from 'preact';
import {
  currentRole,
  hasCapability,
} from '../lib/auth';
import { brand, DEFAULT_COMPANY_NAME, DEFAULT_COMPANY_TAGLINE } from '../lib/theme';

const STORAGE_KEY = 'cce_sidebar_collapsed';
export const sidebarCollapsed = signal(localStorage.getItem(STORAGE_KEY) === 'true');
export const mobileMenuOpen = signal(false);

export function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  localStorage.setItem(STORAGE_KEY, String(sidebarCollapsed.value));
}

export function toggleMobileMenu() {
  mobileMenuOpen.value = !mobileMenuOpen.value;
}

function Icon({ children, class: cls = '' }: { children: ComponentChildren; class?: string }) {
  return (
    <svg class={`w-[18px] h-[18px] shrink-0 ${cls}`} fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round">
      {children}
    </svg>
  );
}

interface NavItem {
  href: string;
  label: string;
  icon: ComponentChildren;
  section: string;
  // Capability required to see this item (Wave 4a permission profiles). When
  // set, the item is shown only if the principal holds this capability, and the
  // value MUST equal the capability its route gates on in App.tsx so nav
  // visibility and route access never diverge. Value is one of the backend
  // capability strings (see src/lib/auth/permissions.ts). This is the same gate
  // the backend uses; the backend still enforces access, this only hides what
  // the principal can't use. Omitted = visible to everyone (the route is also
  // ungated). The legacy per-item minRole gate was removed in Wave 4d: every
  // privileged tab now keys off a capability that matches its route exactly.
  minCapability?: string;
}

export const NAV_ITEMS: NavItem[] = [
  {
    // Wave 5 (granular RBAC): per-tab read cap. Matches the /  route gate
    // (overview:read) exactly so nav visibility and route access never diverge.
    // Held by viewer and up (the 12 viewer-tier reads that replace the coarse
    // dashboard:read umbrella); a custom profile may grant it alone.
    href: '/', label: 'Overview', section: 'Core', minCapability: 'overview:read',
    icon: <Icon><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></Icon>,
  },
  {
    href: '/agents', label: 'Agents', section: 'Core', minCapability: 'agents:read',
    icon: <Icon><path d="M12 8V4H8" /><rect x="4" y="8" width="16" height="12" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></Icon>,
  },
  {
    href: '/chat', label: 'Chat', section: 'Core', minCapability: 'chat:read',
    icon: <Icon><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></Icon>,
  },
  {
    // Model Playground — compare how different Bedrock models answer one prompt.
    // Shares the chat:read gate (and ROUTE_TABLE minRole 'viewer') with Chat.
    href: '/playground', label: 'Playground', section: 'Core', minCapability: 'chat:read',
    icon: <Icon><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></Icon>,
  },
  {
    href: '/jarvis', label: 'Jarvis', section: 'Core',
    icon: <Icon><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" /><path d="M19 10v1a7 7 0 0 1-14 0v-1" /><line x1="12" y1="18" x2="12" y2="22" /></Icon>,
  },
  {
    href: '/sessions', label: 'Sessions', section: 'Operations', minCapability: 'sessions:read',
    icon: <Icon><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></Icon>,
  },
  {
    href: '/usage', label: 'Usage', section: 'Operations', minCapability: 'usage:read',
    icon: <Icon><line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" /></Icon>,
  },
  {
    href: '/cost', label: 'Cost', section: 'Operations', minCapability: 'cost:write',
    icon: <Icon><line x1="12" y1="1" x2="12" y2="23" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></Icon>,
  },
  {
    href: '/audit', label: 'Audit Log', section: 'Operations', minCapability: 'audit:read',
    icon: <Icon><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /><polyline points="10 9 9 9 8 9" /></Icon>,
  },
  {
    href: '/kill-switches', label: 'Kill Switches', section: 'Security', minCapability: 'security:write',
    icon: <Icon><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><line x1="8" y1="11" x2="16" y2="11" /></Icon>,
  },
  {
    href: '/dlp', label: 'DLP & Exfil', section: 'Security', minCapability: 'security:write',
    icon: <Icon><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></Icon>,
  },
  {
    href: '/panic', label: 'Panic', section: 'Security', minCapability: 'security:write',
    icon: <Icon><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></Icon>,
  },
  {
    href: '/rate-limits', label: 'Rate Limits', section: 'Security', minCapability: 'security:write',
    icon: <Icon><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /><line x1="2" y1="12" x2="6" y2="12" /></Icon>,
  },
  {
    // Operator-tier READ surface. Matches the /security-posture route gate
    // (posture:read) exactly so nav visibility and route access never diverge.
    // posture:read is held by operator + admin + owner (read-only); it is
    // distinct from the admin-only security:read (IAM) / security:write.
    href: '/security-posture', label: 'Security Posture', section: 'Security', minCapability: 'posture:read',
    icon: <Icon><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="M9 12l2 2 4-4" /></Icon>,
  },
  {
    // Operator-tier READ surface. Matches the /compliance route gate
    // (compliance:read) exactly so nav visibility and route access never
    // diverge. compliance:read is held by operator + admin + owner (read-only);
    // it scores the SOC 2 / HIPAA control catalog against live posture signals.
    href: '/compliance', label: 'Compliance', section: 'Security', minCapability: 'compliance:read',
    icon: <Icon><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><path d="m9 15 2 2 4-4" /></Icon>,
  },
  {
    href: '/alerting', label: 'Alerting', section: 'Security', minCapability: 'security:write',
    icon: <Icon><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></Icon>,
  },
  {
    // Operator-tier READ surface. Matches the /integrations route gate
    // (integrations:read) exactly so nav visibility and route access never
    // diverge. integrations:read is held by operator + admin + owner (read-only).
    href: '/integrations', label: 'Integrations', section: 'Security', minCapability: 'integrations:read',
    icon: <Icon><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></Icon>,
  },
  {
    href: '/vectors', label: 'Knowledge', section: 'Advanced', minCapability: 'vectors:read',
    icon: <Icon><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></Icon>,
  },
  {
    href: '/missions', label: 'Missions', section: 'Advanced', minCapability: 'missions:read',
    icon: <Icon><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2" /></Icon>,
  },
  {
    href: '/memories', label: 'Memories', section: 'Advanced', minCapability: 'memories:read',
    icon: <Icon><path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 2.12 1.2 3.96 2.94 4.88" /><path d="M14.5 2A5.5 5.5 0 0 1 20 7.5c0 2.12-1.2 3.96-2.94 4.88" /><path d="M8.5 12.5c0 3.04 1.57 5.7 3.5 7.5 1.93-1.8 3.5-4.46 3.5-7.5" /><path d="M6.94 12.38C5.1 13.6 4 15.69 4 18a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2c0-2.31-1.1-4.4-2.94-5.62" /></Icon>,
  },
  {
    href: '/hive', label: 'Hive Mind', section: 'Advanced', minCapability: 'hive:read',
    icon: <Icon><circle cx="12" cy="5" r="3" /><circle cx="19" cy="12" r="3" /><circle cx="5" cy="12" r="3" /><circle cx="12" cy="19" r="3" /><line x1="12" y1="8" x2="12" y2="16" /><line x1="14.5" y1="6.5" x2="17" y2="10" /><line x1="9.5" y1="6.5" x2="7" y2="10" /></Icon>,
  },
  {
    href: '/scheduled', label: 'Scheduled', section: 'Advanced', minCapability: 'scheduled:read',
    icon: <Icon><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></Icon>,
  },
  {
    href: '/warroom', label: 'War Room', section: 'Collaboration', minCapability: 'warroom:read',
    icon: <Icon><path d="M15 10l4.553-2.276A1 1 0 0 1 21 8.618v6.764a1 1 0 0 1-1.447.894L15 14v-4z" /><rect x="3" y="6" width="12" height="12" rx="2" /></Icon>,
  },
  {
    // Member management. The TAB and the /members ROUTE both gate on members:read
    // (operator + admin + owner) so nav visibility and route access never diverge:
    // a members:read principal sees the tab and opens a read-only Members page.
    // The in-page mutations (invite / change-role / disable + custom-profile CRUD)
    // gate on members:write (see Members.tsx); the backend re-checks every route.
    href: '/members', label: 'Members', section: 'Team', minCapability: 'members:read',
    icon: <Icon><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></Icon>,
  },
  {
    href: '/settings', label: 'Settings', section: 'Account',
    icon: <Icon><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></Icon>,
  },
];

const sections = ['Core', 'Operations', 'Security', 'Advanced', 'Collaboration', 'Team', 'Account'];

function SidebarContent({ collapsed, onNavClick }: { collapsed: boolean; onNavClick?: () => void }) {
  const [location] = useLocation();
  // currentRole is null only before /whoami has been attempted. The capability
  // set hydrates from the same localStorage cache as the role and is set by the
  // same loadRole() call, so "role resolved" is a sound proxy for "capabilities
  // resolved". Until then we fail closed and hide capability-gated items so a
  // privileged tab never flashes in before we know the principal holds it.
  const identityResolved = currentRole.value !== null;
  // Visibility gate. The backend authorizes every route regardless; this only
  // decides what the nav SHOWS, so it fails closed to hide privileged tabs.
  //  - item.minCapability → use hasCapability (the permission profiles, the same
  //    gate the backend uses AND the same capability the item's route gates on).
  //    Hidden until identity resolves so a privileged tab never flashes in.
  //  - no minCapability → ungated, visible to everyone (its route is ungated too).
  const canSee = (item: NavItem) => {
    if (item.minCapability) {
      return identityResolved && hasCapability(item.minCapability);
    }
    return true;
  };

  // White-label brand, read from the same live `brand` signal Header.tsx
  // consumes so the top-left identity re-skins the moment the active theme
  // changes. Falls back to the default company name when unset; the company
  // logo only renders when an explicit logo_url is configured, otherwise we
  // keep the tasteful default gradient mark.
  const companyName = brand.value.companyName?.trim() || DEFAULT_COMPANY_NAME;
  const logoUrl = brand.value.logoUrl?.trim() || null;
  // The subtitle is theme-driven; an unset tagline keeps the stock "Enterprise".
  const tagline = brand.value.tagline?.trim() || DEFAULT_COMPANY_TAGLINE;

  return (
    <>
      <div class="flex items-center gap-3 h-[var(--header-height)] border-b border-border px-4 shrink-0">
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={`${companyName} logo`}
            class="w-8 h-8 shrink-0 object-contain rounded-lg"
          />
        ) : (
          <div class="w-8 h-8 bg-gradient-to-br from-claw-500 to-purple-600 rounded-lg flex items-center justify-center shrink-0">
            <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round">
              <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
            </svg>
          </div>
        )}
        {!collapsed && (
          <div class="min-w-0">
            <h1 class="text-heading-sm text-primary font-bold truncate">{companyName}</h1>
            <p class="text-overline text-muted uppercase tracking-wider truncate">{tagline}</p>
          </div>
        )}
      </div>

      <nav class="flex-1 overflow-y-auto py-3 px-2 space-y-4" role="navigation" aria-label="Main">
        {sections.map((section) => {
          const items = NAV_ITEMS.filter((i) => i.section === section && canSee(i));
          if (items.length === 0) return null;
          return (
            <div key={section} role="group" aria-label={section}>
              {!collapsed && (
                <p class="text-overline text-muted uppercase tracking-wider px-3 mb-1">{section}</p>
              )}
              <div class="space-y-0.5">
                {items.map((item) => {
                  const active = item.href === '/'
                    ? location === '/'
                    : location.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={onNavClick}
                      data-tour={`nav:${item.href}`}
                      class={`flex items-center gap-3 rounded-lg transition-colors duration-fast
                        ${collapsed ? 'justify-center px-2 py-2.5' : 'px-3 py-2'}
                        ${active
                          ? 'bg-primary/10 text-primary font-medium'
                          : 'text-secondary hover:bg-surface-hover hover:text-primary'}`}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? item.label : undefined}
                    >
                      <span aria-hidden="true">{item.icon}</span>
                      {!collapsed && <span class="text-body-sm truncate">{item.label}</span>}
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div class="border-t border-border p-2 shrink-0">
        <button
          onClick={toggleSidebar}
          class="w-full flex items-center justify-center gap-2 px-3 py-2 text-caption text-muted hover:text-secondary rounded-lg hover:bg-surface-hover transition-colors"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <svg class={`w-4 h-4 transition-transform duration-normal ${collapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
          </svg>
          {!collapsed && <span>Collapse</span>}
        </button>
      </div>
    </>
  );
}

export function Sidebar() {
  const collapsed = sidebarCollapsed.value;
  const mobileOpen = mobileMenuOpen.value;

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        class={`hidden lg:flex fixed top-0 left-0 h-full bg-surface border-r border-border flex-col transition-all duration-normal z-40
          ${collapsed ? 'w-[var(--sidebar-width-collapsed)]' : 'w-[var(--sidebar-width)]'}`}
      >
        <SidebarContent collapsed={collapsed} />
      </aside>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div class="lg:hidden fixed inset-0 z-50">
          <div
            class="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => { mobileMenuOpen.value = false; }}
          />
          <aside class="absolute top-0 left-0 h-full w-[var(--sidebar-width)] bg-surface border-r border-border flex flex-col page-enter">
            <SidebarContent collapsed={false} onNavClick={() => { mobileMenuOpen.value = false; }} />
          </aside>
        </div>
      )}
    </>
  );
}
