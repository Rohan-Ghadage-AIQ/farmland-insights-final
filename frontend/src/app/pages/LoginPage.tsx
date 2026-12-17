import type { ReactNode } from 'react';
import { EmptyState, LeafIcon } from '@/components/ui';
import { ThemeToggle } from '../theme';

/** Welcome page: the brand, one sentence on what the app does, and the sign-in card below it. */
export function LoginPage({ children }: { readonly children?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <div className="flex justify-end p-3 sm:p-4">
        <ThemeToggle />
      </div>
      <main
        id="main"
        className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 pb-12 sm:px-6"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <span
            aria-hidden="true"
            className="grid size-14 place-items-center rounded-panel bg-accent text-accent-fg"
          >
            <LeafIcon size={30} />
          </span>
          <h1 className="text-xl font-semibold tracking-tight text-fg">Farmland Insights</h1>
          <p className="max-w-sm text-md text-fg-muted">
            Outline your field on a map, choose a crop and dates, and see how healthy your crop is
            from satellite pictures.
          </p>
        </div>
        <div className="rounded-panel border border-border bg-surface p-5 sm:p-6">
          {children ?? (
            <EmptyState
              title="Sign in"
              description="The sign-in and create-account forms appear here."
              headingLevel={2}
            />
          )}
        </div>
      </main>
    </div>
  );
}
