import { useState, useEffect } from 'preact/hooks';
import { Route, Switch, Router } from 'wouter-preact';
import { getToken, setToken, isRemembered } from './lib/api';
import { currentRole, ROLE_RANK, loadRole, type Role } from './lib/auth';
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
import { Jarvis } from './routes/Jarvis';
import { Login } from './pages/Login';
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
      <AuthGate>
        <AppShell />
      </AuthGate>
    </Router>
  );
}
