import { useCallback, useEffect, useRef } from "react";

/** The element a stage marks to take focus when it appears: its heading, or its first control. */
export type FocusTarget = (element: HTMLElement | null) => void;

/** Whether focus has dropped to the page, as when the control that held it left the page or turned disabled. */
const focusLost = (): boolean => {
  const { activeElement, body } = document;
  return (
    activeElement === null ||
    activeElement === body ||
    activeElement.matches(":disabled")
  );
};

/**
 * Keeps focus with the stage a person works in. When `stage` changes, as on a
 * new stage or a failed request, the control that held focus may have left or
 * turned disabled: this then moves focus to the element the returned ref marks. It does nothing on the first
 * render, and nothing while the person has put focus elsewhere.
 */
export const useStageFocus = (stage: string): FocusTarget => {
  const target = useRef<HTMLElement | null>(null);
  const shown = useRef(stage);
  useEffect(() => {
    if (shown.current === stage) return;
    shown.current = stage;
    if (focusLost()) target.current?.focus();
  }, [stage]);
  return useCallback((element) => {
    target.current = element;
  }, []);
};
