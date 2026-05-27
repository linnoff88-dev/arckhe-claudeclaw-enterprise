import { signal } from '@preact/signals';
import { Link, useLocation } from 'wouter-preact';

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

interface NavItem {
  href: string;
  label: string;
  icon: string;
  section: string;
}

const NAV_ITEMS: NavItem[] = [
  { href: '/', label: 'Overview', icon: '📊', section: 'Core' },
  { href: '/agents', label: 'Agents', icon: '🤖', section: 'Core' },
  { href: '/chat', label: 'Chat', icon: '💬', section: 'Core' },
  { href: '/sessions', label: 'Sessions', icon: '📝', section: 'Operations' },
  { href: '/usage', label: 'Usage', icon: '📈', section: 'Operations' },
  { href: '/audit', label: 'Audit Log', icon: '🔍', section: 'Operations' },
  { href: '/kill-switches', label: 'Kill Switches', icon: '🔴', section: 'Advanced' },
  { href: '/vectors', label: 'Knowledge', icon: '📚', section: 'Advanced' },
  { href: '/missions', label: 'Missions', icon: '🎯', section: 'Advanced' },
  { href: '/memories', label: 'Memories', icon: '🧠', section: 'Advanced' },
  { href: '/hive', label: 'Hive Mind', icon: '🐝', section: 'Advanced' },
  { href: '/scheduled', label: 'Scheduled', icon: '⏰', section: 'Advanced' },
  { href: '/warroom', label: 'War Room', icon: '🏠', section: 'Collaboration' },
];

const sections = ['Core', 'Operations', 'Advanced', 'Collaboration'];

function SidebarContent({ collapsed, onNavClick }: { collapsed: boolean; onNavClick?: () => void }) {
  const [location] = useLocation();

  return (
    <>
      <div class="flex items-center gap-3 h-[var(--header-height)] border-b border-border px-4 shrink-0">
        <span class="text-2xl">🦞</span>
        {!collapsed && (
          <div class="min-w-0">
            <h1 class="text-heading-sm text-primary font-bold truncate">ClaudeClaw</h1>
            <p class="text-overline text-muted uppercase tracking-wider">Enterprise</p>
          </div>
        )}
      </div>

      <nav class="flex-1 overflow-y-auto py-3 px-2 space-y-4" role="navigation" aria-label="Main">
        {sections.map((section) => {
          const items = NAV_ITEMS.filter((i) => i.section === section);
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
                      class={`flex items-center gap-3 rounded-lg transition-colors duration-fast
                        ${collapsed ? 'justify-center px-2 py-2.5' : 'px-3 py-2'}
                        ${active
                          ? 'bg-primary/10 text-primary font-medium'
                          : 'text-secondary hover:bg-surface-hover hover:text-primary'}`}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? item.label : undefined}
                    >
                      <span class="text-base shrink-0" aria-hidden="true">{item.icon}</span>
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
