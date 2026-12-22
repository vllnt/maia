/** Whether a scroll box holds more than it shows; a pixel of rounding does not count. */
export const overflows = (box: {
  readonly clientHeight: number;
  readonly scrollHeight: number;
}) => box.scrollHeight > box.clientHeight + 1;

/**
 * Makes the scroll box a tab stop while it overflows, so the keyboard can
 * reach and scroll what it holds, and takes the stop away once it fits; it
 * checks again each time the box or its content changes size, as the design
 * system's scroll area does. Returns the call that stops it.
 */
export const keepScrollTabStop = (box: HTMLElement) => {
  const apply = () => {
    if (overflows(box)) box.tabIndex = 0;
    else box.removeAttribute("tabindex");
  };
  const observer = new ResizeObserver(apply);
  observer.observe(box);
  if (box.firstElementChild !== null) observer.observe(box.firstElementChild);
  apply();
  return () => {
    observer.disconnect();
  };
};
