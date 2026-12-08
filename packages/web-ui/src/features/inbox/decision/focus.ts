import { type RefObject, useEffect, useRef } from "react";

/**
 * A ref whose element takes focus when `when` becomes true. Focus follows a
 * person's move to a view that replaces the one they acted in, so a keyboard
 * or screen reader user stays on the page when the control they used goes away.
 */
export const useFocusWhen = <TElement extends HTMLElement>(
  when: boolean,
): RefObject<null | TElement> => {
  const ref = useRef<TElement>(null);
  useEffect(() => {
    if (when) ref.current?.focus();
  }, [when]);
  return ref;
};
