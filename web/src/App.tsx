import { useState, useEffect } from 'preact/hooks';
import { Route, Switch, Router } from 'wouter-preact';
import { api, getToken, setToken } from './lib/api';
import {
  currentRole,
  loadRole,
  hasCapability,
} from './lib/auth';
import './lib/theme';
import { Sidebar, sidebarCollapsed } from './components/Sidebar';
import { Header } from './components/Header';
import { ToastContainer } from './components/Toast';
import { JarvisWidget } from './components/JarvisWidget';
import { EmptyState } from './components/EmptyState';
import { OnboardingWizard } from './components/OnboardingWizard';
import { TourOverlay } from './components/TourOverlay';
import { startTour } from './lib/tour/engine';
import { ErrorBoundary } from './components/ErrorBoundary';

import { Overview } from './pages/Overview';
import { Agents } from './pages/Agents';
import { AgentDetail } from './pages/AgentDetail';
import { Chat } from './pages/Chat';
import { Playground } from './pages/Playground';
import { Sessions } from './pages/Sessions';
import { Usage } from './pages/Usage';
import { Cost } from './pages/Cost';
import { AuditLog } from './pages/AuditLog';
import { KillSwitches } from './pages/KillSwitches';
import { DLP } from './pages/DLP';
import { Panic } from './pages/Panic';
import { RateLimits } from './pages/RateLimits';
import { SecurityPosture } from './pages/SecurityPosture';
import { Compliance } from './pages/Compliance';
import { Alerting } from './pages/Alerting';
import { Integrations } from './pages/Integrations';
import { Vectors } from './pages/Vectors';
import { Missions } from './pages/Missions';
import { Memories } from './pages/Memories';
import { HiveMind } from './pages/HiveMind';
import { ScheduledTasks } from './pages/ScheduledTasks';
import { WarRoom } from './pages/WarRoom';
import { Settings } from './pages/Settings';
import Members from './pages/Members';
import { Jarvis } from './routes/Jarvis';
import { Login } from './pages/Login';
import { AcceptInvite } from './pages/AcceptInvite';
import { VerifyLogin } from './pages/VerifyLogin';
import { NotFound } from './pages/NotFound';

function AuthGate({ children }: { children: preact.ComponentChildren }) {
  const [token, setTokenState] = useState(getToken());

  if (!token) {
    return (
      <Login onLogin={(t, remember) => {
        setToken(t, remember);
        setTokenState(t);
      }} />
    );
  }

  return <>{children}</>;
}

/**
 * Capability gate for the Wave 4a/4b permission profiles, now the AUTHORITATIVE
 * client gate for every privileged route (Wave 4c). It replaces the legacy
 * viewer/operator/admin role-rank gate (RequireRole) so templated profiles
 * (viewer/analyst/operator/admin/owner) AND fully custom profiles both work off
 * one mechanism: hasCapability(), the same flat capability check the backend
 * uses (src/lib/auth/permissions.ts). The env root/owner token resolves to
 * ALL_CAPABILITIES so it passes every gate.
 *
 * currentRole resolves to null only before /whoami has been attempted; while it
 * is null we show the neutral "checking" state. The capability set hydrates from
 * the same localStorage cache as the role and is set by the same loadRole()
 * call, so "role resolved" is a sound proxy for "capabilities resolved" — until
 * then we fail closed (no flash of a privileged surface). The backend is the
 * real authority; this only hides a surface the principal can't use.
 */
function RequireCapability({
  need,
  label,
  children,
}: {
  need: string;
  label: string;
  children: preact.ComponentChildren;
}) {
  if (currentRole.value === null) {
    return <div class="text-body-sm text-muted py-16 text-center">Checking permissions...</div>;
  }
  if (!hasCapability(need)) {
    return (
      <EmptyState
        title={`${label} access required`}
        description={`This page needs the "${need}" permission. Your account does not hold it. Ask an administrator to update your profile.`}
      />
    );
  }
  return <>{children}</>;
}

function AppShell() {
  const collapsed = sidebarCollapsed.value;
  const [showOnboarding, setShowOnboarding] = useState(!localStorage.getItem('cce_onboarded'));

  useEffect(() => { loadRole(); }, []);

  // Warm the GET cache for the most-visited tabs once the shell is idle, so a
  // first click on Agents/Sessions/Audit/Kill Switches paints instantly instead
  // of cold-fetching behind a skeleton. The last two entries are the Overview's
  // OWN unique reads (its other three are shared with the tabs above) — without
  // them, returning to the landing page was the one cold tab switch left, gated
  // on the slowest endpoint. Fire-and-forget: failures are ignored (the tab
  // will just fetch normally) and the 1.5s delay keeps the prefetch from
  // competing with the landing page's own requests.
  useEffect(() => {
    const t = setTimeout(() => {
      for (const path of [
        '/agents',
        '/sessions',
        '/kill-switches',
        '/audit?days=7',
        '/cost-today',
        '/usage/daily?agentId=all&days=7',
      ]) {
        api.get(path).catch(() => {});
      }
    }, 1500);
    return () => clearTimeout(t);
  }, []);

  return (
    <div class="min-h-screen bg-page">
      <a href="#main-content" class="skip-to-content">Skip to content</a>
      <Sidebar />
      <div
        class={`transition-all duration-normal ${collapsed ? 'lg:ml-[var(--sidebar-width-collapsed)]' : 'lg:ml-[var(--sidebar-width)]'}`}
      >
        <Header />
        <main id="main-content" data-jarvis-readable class="p-4 sm:p-6 lg:p-8 page-enter" role="main">
          <ErrorBoundary>
          <Switch>
            {/* Wave 5 (granular RBAC): the 12 data tabs the old coarse
                dashboard:read umbrella exposed are now each gated on their own
                per-tab read capability. Every templated profile that held
                dashboard:read (viewer and up) ALSO holds all 12 per-tab viewer
                reads (src/lib/auth/permissions.ts VIEWER_CAPS), so templated
                behaviour is IDENTICAL — no principal loses a tab. The split only
                lets a CUSTOM profile grant a single tab. Each need= here MUST
                equal the route's cap in the Jarvis route-manifest (ROUTE_TABLE)
                and the matching Sidebar minCapability so nav and route never
                diverge. The env root/owner resolves to ALL_CAPABILITIES and
                passes every gate. The :param detail routes (/agents/:id,
                /chat/:agentId) inherit access from their parent tab and are
                intentionally left ungated here (a child of an already-granted
                tab). */}
            <Route path="/"><RequireCapability need="overview:read" label="Overview"><Overview /></RequireCapability></Route>
            <Route path="/agents"><RequireCapability need="agents:read" label="Agents"><Agents /></RequireCapability></Route>
            <Route path="/agents/:id" component={AgentDetail} />
            <Route path="/chat"><RequireCapability need="chat:read" label="Chat"><Chat /></RequireCapability></Route>
            <Route path="/chat/:agentId" component={Chat} />
            <Route path="/playground"><RequireCapability need="chat:read" label="Playground"><Playground /></RequireCapability></Route>
            <Route path="/sessions"><RequireCapability need="sessions:read" label="Sessions"><Sessions /></RequireCapability></Route>
            <Route path="/usage"><RequireCapability need="usage:read" label="Usage"><Usage /></RequireCapability></Route>
            {/* Cost dashboard ROUTE → cost:write (operator-tier). This PRESERVES
                the pre-Wave-4 baseline gate (RequireRole need="operator"): the
                /cost surface stays operator-or-stricter and is NOT widened to the
                analyst-tier cost:read. cost:write lives in operator/admin/owner,
                exactly the principals the operator role gated. The in-page cost-cap
                edit controls also gate on cost:write (see Cost.tsx). Gating the
                route on cost:read would let an analyst-tier principal reach a
                surface that previously required operator — a permissiveness
                regression — so we keep the operator-tier capability here. */}
            <Route path="/cost"><RequireCapability need="cost:write" label="Cost"><Cost /></RequireCapability></Route>
            <Route path="/audit"><RequireCapability need="audit:read" label="Audit Log"><AuditLog /></RequireCapability></Route>
            {/* Security CONTROL surfaces (mutations) → security:write. Old gate was
                admin; security:write is admin/owner-only, so the same principals
                pass — equivalent, never wider. */}
            <Route path="/kill-switches"><RequireCapability need="security:write" label="Kill Switches"><KillSwitches /></RequireCapability></Route>
            <Route path="/dlp"><RequireCapability need="security:write" label="DLP &amp; Exfil"><DLP /></RequireCapability></Route>
            <Route path="/panic"><RequireCapability need="security:write" label="Panic"><Panic /></RequireCapability></Route>
            <Route path="/rate-limits"><RequireCapability need="security:write" label="Rate Limits"><RateLimits /></RequireCapability></Route>
            {/* Security/posture READ surfaces → operator-tier read capabilities.
                The corrected taxonomy separates READ from the admin-only
                security:read (IAM) and security:write (mutations): posture-read
                is posture:read and integrations-read is integrations:read, both
                granted to operator + admin + owner. This RESTORES operator read
                access to the two surfaces (the pre-Wave-4 baseline was the
                operator role), without widening to viewer/analyst. The backend
                posture/integrations GET routes must accept the SAME capability
                (operator-or-stricter); see contractNotes for the cross-file
                follow-up that defines these caps in the templated profiles. */}
            <Route path="/security-posture"><RequireCapability need="posture:read" label="Security Posture"><SecurityPosture /></RequireCapability></Route>
            {/* Compliance gap analysis (SOC 2 + HIPAA) → compliance:read, an
                operator-tier READ that re-reads the same posture signals
                posture:read exposes. Matches the Sidebar minCapability so nav
                visibility and route access never diverge. */}
            <Route path="/compliance"><RequireCapability need="compliance:read" label="Compliance"><Compliance /></RequireCapability></Route>
            <Route path="/alerting"><RequireCapability need="security:write" label="Alerting"><Alerting /></RequireCapability></Route>
            <Route path="/integrations"><RequireCapability need="integrations:read" label="Integrations"><Integrations /></RequireCapability></Route>
            <Route path="/vectors"><RequireCapability need="vectors:read" label="Knowledge"><Vectors /></RequireCapability></Route>
            <Route path="/missions"><RequireCapability need="missions:read" label="Missions"><Missions /></RequireCapability></Route>
            <Route path="/memories"><RequireCapability need="memories:read" label="Memories"><Memories /></RequireCapability></Route>
            <Route path="/hive"><RequireCapability need="hive:read" label="Hive Mind"><HiveMind /></RequireCapability></Route>
            <Route path="/scheduled"><RequireCapability need="scheduled:read" label="Scheduled"><ScheduledTasks /></RequireCapability></Route>
            <Route path="/warroom"><RequireCapability need="warroom:read" label="War Room"><WarRoom /></RequireCapability></Route>
            {/* The Members page is READABLE by members:read (operator + admin +
                owner) — the backend GET /members and GET /profiles accept
                members:read OR members:write. Mutations inside the page gate on
                members:write (see Members.tsx). Gating the route on members:read
                matches the backend's read authorization; the page itself stays
                read-only for a members:read principal. */}
            <Route path="/members">
              <RequireCapability need="members:read" label="Team">
                <Members />
              </RequireCapability>
            </Route>
            <Route path="/settings" component={Settings} />
            {/* Jarvis gates itself via the fail-closed manifest; no capability gate. */}
            <Route path="/jarvis" component={Jarvis} />
            <Route component={NotFound} />
          </Switch>
          </ErrorBoundary>
        </main>
      </div>
      <ToastContainer />
      <JarvisWidget />
      <TourOverlay />
      {showOnboarding && (
        <OnboardingWizard
          onComplete={(takeTour) => {
            setShowOnboarding(false);
            // Hand off to the full guided tour when the user opts in. Deferred a
            // tick so the wizard unmounts before the overlay measures the page.
            if (takeTour) setTimeout(() => startTour(), 50);
          }}
        />
      )}
    </div>
  );
}

export function App() {
  return (
    <Router base="/dashboard">
      {/*
        Pre-auth routes. /accept and /verify are reached from a magic-link
        email BEFORE the user has a session, so they MUST render outside the
        AuthGate. Each stores the returned session token via the shared onLogin
        flow (setToken) and then redirects into the authenticated shell. Every
        other path falls through to AuthGate → AppShell.
      */}
      <Switch>
        <Route path="/accept">
          <AcceptInvite
            onLogin={(t: string, remember: boolean) => setToken(t, remember)}
          />
        </Route>
        <Route path="/verify">
          <VerifyLogin
            onLogin={(t: string, remember: boolean) => setToken(t, remember)}
          />
        </Route>
        <Route>
          <AuthGate>
            <AppShell />
          </AuthGate>
        </Route>
      </Switch>
    </Router>
  );
}
