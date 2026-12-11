import { ModalSurface, type ModalSurfaceProps } from './ModalSurface';

export type DialogProps = ModalSurfaceProps;

/**
 * Centered modal for decisions and confirmations (for example "This may take several minutes").
 * On phones it docks to the bottom edge as a sheet, which is easier to reach with a thumb.
 */
export function Dialog(props: DialogProps) {
  return (
    <ModalSurface
      {...props}
      panelClassName={
        'fi-slide-up top-1/2 left-1/2 w-[min(34rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] ' +
        '-translate-x-1/2 -translate-y-1/2 rounded-panel ' +
        'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:w-full max-sm:max-h-[90dvh] ' +
        'max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0'
      }
    />
  );
}
