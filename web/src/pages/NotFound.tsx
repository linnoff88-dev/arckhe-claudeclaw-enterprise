import { Link } from 'wouter-preact';
import { Button } from '../components/Button';

export function NotFound() {
  return (
    <div class="flex flex-col items-center justify-center py-24 text-center">
      <div class="text-6xl mb-4">🦞</div>
      <h1 class="text-display-lg text-primary font-bold mb-2">404</h1>
      <p class="text-body text-secondary mb-8">This page doesn't exist or has been moved.</p>
      <div class="flex gap-3">
        <Link href="/">
          <Button variant="primary">Go to Overview</Button>
        </Link>
        <Link href="/agents">
          <Button variant="secondary">View Agents</Button>
        </Link>
      </div>
    </div>
  );
}
