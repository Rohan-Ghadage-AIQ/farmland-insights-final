import * as RadixPopover from '@radix-ui/react-popover';
import type { ComponentProps } from 'react';
import { cn } from './cn';

/** Small floating panel opened from a button (for example the user menu). Esc closes it. */
export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverClose = RadixPopover.Close;

export function PopoverContent({
  className,
  align = 'end',
  sideOffset = 8,
  ...rest
}: ComponentProps<typeof RadixPopover.Content>) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(
          'fi-fade-in z-50 w-72 max-w-[calc(100vw-1rem)] rounded-panel border border-border bg-surface p-3 text-fg shadow-float',
          className,
        )}
        {...rest}
      />
    </RadixPopover.Portal>
  );
}
