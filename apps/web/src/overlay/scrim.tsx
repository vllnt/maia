/**
 * The veil behind a pane that covers the page on a narrow screen: a tap on it
 * closes the pane. It sits under the 40 px top bar, so the bar's toggle stays
 * in reach, and it vanishes from `lg` up, where the panes sit beside the page.
 * Screen readers skip it; the pane's own toggle is the accessible way to close.
 */
export const Scrim = ({
  name,
  onClose,
}: {
  /** Names the pane the veil belongs to, in `data-scrim`. */
  readonly name: string;
  readonly onClose: () => void;
}) => (
  <button
    aria-hidden="true"
    className="fixed inset-x-0 bottom-0 top-10 z-20 bg-background/80 lg:hidden"
    data-scrim={name}
    onClick={onClose}
    tabIndex={-1}
    type="button"
  />
);
