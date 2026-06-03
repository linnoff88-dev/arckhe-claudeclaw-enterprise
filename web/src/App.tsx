import { useState, useEffect } from 'preact/hooks';
import { Route, Switch, Router } from 'wouter-preact';
import { getToken, setToken } from './lib/api';
import {
  currentRole,
  ROLE_RANK,
  loadRole,
  hasCapability,
  type Role,
} from './lib/auth';
import './lib/theme';
import { Sidebar, sidebarCollapsed } from './components/Sidebar';
import { Header } from './components/Header';
import { ToastContainer } from './components/Toast';
import { JarvisWidget } from './components/JarvisWidget';
import { EmptyState } from './components/EmptyState';
import { OnboardingWizard } from './components/OnboardingWizard';
import { ErrorBoundary } from './components/ErrorBoundary';

import { Overview } from './pages/Overview';
import { Agents } from './pages/Agents';
import { AgentDetail } from './pages/AgentDetail';
import { Chat } from './pages/Chat';
import { Sessions } from './pages/Sessions';
import { Usage } from './pages/Usage';
import { Cost } from './pages/Cost';
import { AuditLog } from './pages/AuditLog';
import { KillSwitches } from './pages/KillSwitches';
import { DLP } from './pages/DLP';
import { Panic } from './pages/Panic';
import { RateLimits } from './pages/RateLimits';
import { SecurityPosture } from './pages/SecurityPosture';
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
 * Legacy role gate (preserved). Tokens minted before Wave 4a carry only a
 * role; this keeps the original viewer/operator/admin rank check working so we
 * never regress the existing gating. New, finer-grained surfaces gate on a
 * capability via RequireCapability instead. The backend re-authorizes every
 * route regardless — this only decides what the UI renders.
 */
function RequireRole({ need, children }: { need: Role; children: preact.ComponentChildren }) {
  const role = currentRole.value;
  if (role === null) {
    return <div class="text-body-sm text-muted py-16 text-center">Checking permissions...</div>;
  }
  if (ROLE_RANK[role] < ROLE_RANK[need]) {
    return (
      <EmptyState
        title={`${need.charAt(0).toUpperCase() + need.slice(1)} access required`}
        description={`This page needs the ${need} role. Your token is scoped to ${role}. Ask an administrator to issue a token with the right role.`}
      />
    );
  }
  return <>{children}</>;
}

/**
 * Capability gate for the Wave 4a/4b permission profiles. Mirrors RequireRole
 * but funnels through hasCapability() (the same gate the backend uses) instead
 * of the legacy role rank. currentRole resolves to null only before whoami has
 * been attempted; while it is null we show the neutral "checking" state (the
 * capability set hydrates from cache alongside the role, so this matches the
 * RequireRole timing) rather than flashing a denial. The backend is the real
 * authority; this only hides a surface the principal can't use.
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

  return (
    <div class="min-h-screen bg-page">
      <a href="#main-content" class="skip-to-content">Skip to content</a>
      <Sidebar />
      <div
        class={`transition-all duration-normal ${collapsed ? 'lg:ml-[var(--sidebar-width-collapsed)]' : 'lg:ml-[var(--sidebar-width)]'}`}
      >
        <Header />
        <main id="main-content" class="p-4 sm:p-6 lg:p-8 page-enter" role="main">
          <ErrorBoundary>
          <Switch>
            <Route path="/" component={Overview} />
            <Route path="/agents" component={Agents} />
            <Route path="/agents/:id" component={AgentDetail} />
            <Route path="/chat" component={Chat} />
            <Route path="/chat/:agentId" component={Chat} />
            <Route path="/sessions" component={Sessions} />
            <Route path="/usage" component={Usage} />
            <Route path="/cost"><RequireRole need="operator"><Cost /></RequireRole></Route>
            <Route path="/audit" component={AuditLog} />
            <Route path="/kill-switches"><RequireRole need="admin"><KillSwitches /></RequireRole></Route>
            <Route path="/dlp"><RequireRole need="admin"><DLP /></RequireRole></Route>
            <Route path="/panic"><RequireRole need="admin"><Panic /></RequireRole></Route>
            <Route path="/rate-limits"><RequireRole need="admin"><RateLimits /></RequireRole></Route>
            <Route path="/security-posture"><RequireRole need="operator"><SecurityPosture /></RequireRole></Route>
            <Route path="/alerting"><RequireRole need="admin"><Alerting /></RequireRole></Route>
            <Route path="/integrations"><RequireRole need="operator"><Integrations /></RequireRole></Route>
            <Route path="/vectors" component={Vectors} />
            <Route path="/missions" component={Missions} />
            <Route path="/memories" component={Memories} />
            <Route path="/hive" component={HiveMind} />
            <Route path="/scheduled" component={ScheduledTasks} />
            <Route path="/warroom" component={WarRoom} />
            {/* Member management is admin-tier: gate on the members:write capability. */}
            <Route path="/members">
              <RequireCapability need="members:write" label="Member management">
                <Members />
              </RequireCapability>
            </Route>
            <Route path="/settings" component={Settings} />
            {/* Jarvis gates itself via the fail-closed manifest; no RequireRole. */}
            <Route path="/jarvis" component={Jarvis} />
            <Route component={NotFound} />
          </Switch>
          </ErrorBoundary>
        </main>
      </div>
      <ToastContainer />
      <JarvisWidget />
      {showOnboarding && <OnboardingWizard onComplete={() => setShowOnboarding(false)} />}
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
