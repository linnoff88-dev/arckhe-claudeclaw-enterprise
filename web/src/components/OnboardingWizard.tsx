import { useState } from 'preact/hooks';
import { Button } from './Button';

const STEPS = [
  {
    title: 'Welcome to ClaudeClaw Enterprise',
    body: 'ClaudeClaw manages AI agents that respond on Telegram, Slack, and the dashboard. Here\'s a quick tour of what you can do.',
  },
  {
    title: 'Your Agents',
    body: 'Your agents are listed in the sidebar. Each agent has its own system prompt, model, and channel connections. Click any agent to configure it.',
  },
  {
    title: 'Dashboard Chat',
    body: 'Test any agent directly from the dashboard before connecting it to external channels. Use the Chat page to start a conversation.',
  },
  {
    title: 'Safety & Monitoring',
    body: 'Kill Switches give you emergency control over agent behavior. The Audit Log tracks every action. Usage shows your spend and token consumption.',
  },
];

interface OnboardingWizardProps {
  onComplete: () => void;
}

export function OnboardingWizard({ onComplete }: OnboardingWizardProps) {
  const [step, setStep] = useState(0);
  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;

  const finish = () => {
    localStorage.setItem('cce_onboarded', 'true');
    onComplete();
  };

  return (
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <div class="bg-surface border border-border rounded-xl p-6 max-w-md w-full mx-4 shadow-xl">
        <div class="flex items-center justify-between mb-4">
          <div class="flex gap-1.5">
            {STEPS.map((_, i) => (
              <div
                key={i}
                class={`w-2 h-2 rounded-full transition-colors ${i === step ? 'bg-accent' : i < step ? 'bg-success' : 'bg-border'}`}
              />
            ))}
          </div>
          <span class="text-xs text-muted">{step + 1} of {STEPS.length}</span>
        </div>
        <h2 class="text-lg font-semibold text-primary mb-2">{current.title}</h2>
        <p class="text-sm text-secondary leading-relaxed mb-6">{current.body}</p>
        <div class="flex items-center justify-between">
          <button onClick={finish} class="text-xs text-muted hover:text-secondary transition-colors">
            Skip tour
          </button>
          <div class="flex gap-2">
            {step > 0 && (
              <Button variant="secondary" size="sm" onClick={() => setStep(step - 1)}>
                Back
              </Button>
            )}
            {isLast ? (
              <Button variant="primary" size="sm" onClick={finish}>
                Get started
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={() => setStep(step + 1)}>
                Next
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
