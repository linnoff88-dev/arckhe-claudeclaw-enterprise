import { ComponentChildren } from 'preact';

interface EmptyStateProps {
  icon?: string;
  title: string;
  description?: string;
  action?: ComponentChildren;
  class?: string;
}

export function EmptyState({ icon = '📭', title, description, action, class: className = '' }: EmptyStateProps) {
  return (
    <div class={`flex flex-col items-center justify-center py-16 px-8 text-center ${className}`}>
      <div class="text-5xl mb-4">{icon}</div>
      <h3 class="text-heading-sm text-primary font-semibold mb-2">{title}</h3>
      {description && <p class="text-body-sm text-secondary max-w-sm mb-6">{description}</p>}
      {action}
    </div>
  );
}
