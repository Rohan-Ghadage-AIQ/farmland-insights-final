import { Button, Popover, PopoverContent, PopoverTrigger, Tooltip } from '@/components/ui';
import { useSession, useSignOut } from '../api-hooks';

/**
 * Top-bar user menu (spec 3.2): a round avatar button that opens the signed-in email and a
 * "Sign out" action. On wide screens the email also shows beside the avatar. Renders nothing
 * while signed out.
 */
export function UserMenu() {
  const currentSession = useSession();
  const signOut = useSignOut();

  if (currentSession === null) return null;
  const { email } = currentSession;
  const initial = email.trim().charAt(0).toUpperCase() || '?';

  return (
    <Popover>
      <Tooltip content="Your account" side="bottom">
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            aria-label={`Account menu: ${email}`}
            className="gap-2 px-1.5 lg:pr-3"
          >
            {/*
              The initial is painted by a pseudo-element, not a text node: a text node (even an
              aria-hidden one) counts as visible label text, and the label would no longer start
              with it (WCAG 2.5.3, axe label-content-name-mismatch).
            */}
            <span
              aria-hidden="true"
              data-initial={initial}
              className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-subtle text-sm font-semibold text-accent after:content-[attr(data-initial)]"
            />
            <span className="hidden max-w-48 truncate text-sm text-fg-muted lg:inline">
              {email}
            </span>
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <p className="text-sm text-fg-muted">Signed in as</p>
          <p className="text-base font-medium break-all text-fg">{email}</p>
        </div>
        <Button variant="secondary" onClick={signOut} className="w-full">
          Sign out
        </Button>
      </PopoverContent>
    </Popover>
  );
}
