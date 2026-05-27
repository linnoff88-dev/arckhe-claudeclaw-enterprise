import { useState } from 'preact/hooks';
import { Route, Switch, Link, useLocation, Router } from 'wouter-preact';
import { getToken, setToken } from './lib/api';
import { Agents } from './pages/Agents';
import { AgentDetail } from './pages/AgentDetail';

function LoginGate({ children }: { children: preact.ComponentChildren }) {
  const [token, setTokenState] = useState(getToken());
  if (token) return <>{children}</>;
  return (
    <div class="min-h-screen flex items-center justify-center bg-gray-50">
      <div class="bg-white rounded-xl shadow-lg p-8 w-full max-w-sm">
        <h1 class="text-xl font-bold mb-1">ClaudeClaw</h1>
        <p class="text-sm text-gray-500 mb-6">Enter your dashboard token</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const input = (e.target as HTMLFormElement).elements.namedItem('token') as HTMLInputElement;
            setToken(input.value.trim());
            setTokenState(input.value.trim());
          }}
        >
          <input
            name="token"
            type="password"
            placeholder="Bearer token"
            class="w-full px-3 py-2 border rounded-lg mb-4 text-sm focus:ring-2 focus:ring-claw-500 focus:border-claw-500 outline-none"
            autoFocus
          />
          <button
            type="submit"
            class="w-full bg-claw-600 text-white py-2 rounded-lg font-medium hover:bg-claw-700 transition-colors"
          >
            Sign in
          </button>
        </form>
      </div>
    </div>
  );
}

function Sidebar() {
  const [location] = useLocation();
  const links = [
    { href: '/', label: 'Agents', icon: '\u{1F916}' },
  ];
  return (
    <aside class="w-56 bg-white border-r border-gray-200 min-h-screen p-4 flex flex-col">
      <div class="mb-8">
        <h1 class="text-lg font-bold text-claw-700">ClaudeClaw</h1>
        <p class="text-xs text-gray-400">Enterprise Dashboard</p>
      </div>
      <nav class="flex-1 space-y-1">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            class={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
              location === l.href
                ? 'bg-claw-50 text-claw-700 font-medium'
                : 'text-gray-600 hover:bg-gray-50'
            }`}
          >
            <span>{l.icon}</span>
            {l.label}
          </Link>
        ))}
      </nav>
    </aside>
  );
}

export function App() {
  return (
    <Router base="/dashboard">
      <LoginGate>
        <div class="flex min-h-screen bg-gray-50">
          <Sidebar />
          <main class="flex-1 p-8">
            <Switch>
              <Route path="/" component={Agents} />
              <Route path="/agents/:id" component={AgentDetail} />
              <Route>
                <div class="text-gray-400 text-sm">Page not found</div>
              </Route>
            </Switch>
          </main>
        </div>
      </LoginGate>
    </Router>
  );
}
