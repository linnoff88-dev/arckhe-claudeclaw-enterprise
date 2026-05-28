import { useState } from 'preact/hooks';
import { Route, Switch, Router } from 'wouter-preact';
import { getToken, setToken, isRemembered } from './lib/api';
import './lib/theme';
import { Sidebar, sidebarCollapsed } from './components/Sidebar';
import { Header } from './components/Header';
import { ToastContainer } from './components/Toast';
import { OnboardingWizard } from './components/OnboardingWizard';

import { Overview } from './pages/Overview';
import { Agents } from './pages/Agents';
import { AgentDetail } from './pages/AgentDetail';
import { Chat } from './pages/Chat';
import { Sessions } from './pages/Sessions';
import { Usage } from './pages/Usage';
import { AuditLog } from './pages/AuditLog';
import { KillSwitches } from './pages/KillSwitches';
import { Vectors } from './pages/Vectors';
import { Missions } from './pages/Missions';
import { Memories } from './pages/Memories';
import { HiveMind } from './pages/HiveMind';
import { ScheduledTasks } from './pages/ScheduledTasks';
import { WarRoom } from './pages/WarRoom';
import { Settings } from './pages/Settings';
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

function AppShell() {
  const collapsed = sidebarCollapsed.value;
  const [showOnboarding, setShowOnboarding] = useState(!localStorage.getItem('cce_onboarded'));

  return (
    <div class="min-h-screen bg-page">
      <a href="#main-content" class="skip-to-content">Skip to content</a>
      <Sidebar />
      <div
        class={`transition-all duration-normal ${collapsed ? 'lg:ml-[var(--sidebar-width-collapsed)]' : 'lg:ml-[var(--sidebar-width)]'}`}
      >
        <Header />
        <main id="main-content" class="p-4 sm:p-6 lg:p-8 page-enter" role="main">
          <Switch>
            <Route path="/" component={Overview} />
            <Route path="/agents" component={Agents} />
            <Route path="/agents/:id" component={AgentDetail} />
            <Route path="/chat" component={Chat} />
            <Route path="/chat/:agentId" component={Chat} />
            <Route path="/sessions" component={Sessions} />
            <Route path="/usage" component={Usage} />
            <Route path="/audit" component={AuditLog} />
            <Route path="/kill-switches" component={KillSwitches} />
            <Route path="/vectors" component={Vectors} />
            <Route path="/missions" component={Missions} />
            <Route path="/memories" component={Memories} />
            <Route path="/hive" component={HiveMind} />
            <Route path="/scheduled" component={ScheduledTasks} />
            <Route path="/warroom" component={WarRoom} />
            <Route path="/settings" component={Settings} />
            <Route component={NotFound} />
          </Switch>
        </main>
      </div>
      <ToastContainer />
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
