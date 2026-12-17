import { Slot } from '@radix-ui/react-slot';
import { useId, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import { cn } from './cn';
import { SpinnerIcon } from './icons';
import { Tooltip } from './Tooltip';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'icon' | 'icon-sm';

export interface ButtonProps extends Omit<ComponentProps<'button'>, 'disabled'> {
  /** There is exactly one primary action per screen ("Analyze"); everything else is secondary or ghost. */
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /**
   * Looks and behaves disabled but stays focusable (aria-disabled), so a tooltip can explain
   * why, for example what is missing before "Analyze" can run.
   */
  readonly disabled?: boolean;
  /**
   * Why the button is disabled, in plain words. Shown as a tooltip on hover and keyboard focus,
   * and read out by screen readers as the button's description. Ignored while it is enabled.
   */
  readonly disabledReason?: ReactNode;
  /** Shows a spinner, keeps the label, announces busy and ignores clicks. */
  readonly loading?: boolean;
  /** Render the single child (for example a link) with the button's look. */
  readonly asChild?: boolean;
}

const BASE =
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap ' +
  'select-none transition-[background-color,border-color,color,filter,transform] duration-150 ' +
  'active:translate-y-px aria-disabled:cursor-not-allowed aria-disabled:active:translate-y-0';

// A disabled control stays readable: it swaps to muted surface colours (text still passes 4.5:1)
// instead of fading out, and the cursor says "not available". Focus still works so a tooltip can
// explain why.
const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'border border-transparent bg-accent text-accent-fg hover:brightness-95 active:brightness-90 ' +
    'aria-disabled:border-border-strong aria-disabled:bg-surface-muted aria-disabled:text-fg-muted ' +
    'aria-disabled:hover:brightness-100',
  secondary:
    'border border-border-strong bg-surface text-fg hover:bg-surface-muted active:bg-accent-subtle ' +
    'aria-disabled:border-border aria-disabled:bg-surface aria-disabled:text-fg-muted ' +
    'aria-disabled:hover:bg-surface',
  ghost:
    'border border-transparent text-fg hover:bg-surface-muted active:bg-accent-subtle ' +
    'aria-disabled:text-fg-muted aria-disabled:hover:bg-transparent',
};

// Heights come from tokens: 36-40px on desktop, 44px on touch screens and phones.
const SIZES: Record<ButtonSize, string> = {
  sm: 'h-(--control-h-sm) px-3 text-sm',
  md: 'h-(--control-h) px-4 text-base',
  icon: 'size-(--control-h)',
  'icon-sm': 'size-(--control-h-sm)',
};

export function Button({
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  disabledReason,
  asChild = false,
  type = 'button',
  className,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const inert = disabled || loading;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      // Also stops a disabled submit button from submitting its form.
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  const reasonId = useId();
  const reason = disabled && !loading && disabledReason ? disabledReason : null;

  const classes = cn(BASE, VARIANTS[variant], SIZES[size], className);
  const shared = {
    'data-variant': variant,
    'aria-disabled': inert ? true : undefined,
    'aria-busy': loading ? true : undefined,
    'aria-describedby': reason === null ? undefined : reasonId,
    className: classes,
    onClick: handleClick,
    ...rest,
  } as const;

  const control = asChild ? (
    <Slot {...shared}>{children}</Slot>
  ) : (
    <button type={type} {...shared}>
      {loading ? <SpinnerIcon /> : null}
      {children}
    </button>
  );

  if (reason === null) return control;
  return (
    <>
      <Tooltip content={reason}>{control}</Tooltip>
      <span id={reasonId} className="sr-only">
        {reason}
      </span>
    </>
  );
}
