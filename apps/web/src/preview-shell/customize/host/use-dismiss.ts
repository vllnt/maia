"use client";

import { useEffect, useEffectEvent, useRef } from "react";

import { isTextField, onWindowKeyDown } from "../../frame";

/** What of a key press decides whether it closes Customise. */
export type ClosePress = {
  /** Something before took the key: an open menu or dialog closes itself. */
  readonly defaultPrevented: boolean;
  /** The press started in the Customise panel or the preview bar. */
  readonly inCustomise: boolean;
  /** The press started in a field that takes text. */
  readonly inField: boolean;
  readonly key: string;
};

/**
 * Whether a key press closes Customise: Escape that nothing took before,
 * from inside Customise or from a place that is not another field. Escape in
 * a field elsewhere belongs to that field (it cancels a rename, say).
 */
export const closesCustomise = ({
  defaultPrevented,
  inCustomise,
  inField,
  key,
}: ClosePress): boolean =>
  key === "Escape" && !defaultPrevented && (inCustomise || !inField);

/** The panel and the preview bar carry this attribute; what sits in either belongs to Customise. */
const SURFACE = "[data-customize-surface]";

const isInCustomise = (target: unknown): boolean =>
  target instanceof Element && target.closest(SURFACE) instanceof Element;

const pressOf = (event: KeyboardEvent): ClosePress => ({
  defaultPrevented: event.defaultPrevented,
  inCustomise: isInCustomise(event.target),
  inField: isTextField(event.target),
  key: event.key,
});

/** Calls `listener` with each element that takes the focus; returns the call that stops it. */
const onFocusIn = (listener: (target: EventTarget | null) => void) => {
  const handle = (event: FocusEvent) => {
    listener(event.target);
  };
  window.addEventListener("focusin", handle);
  return () => {
    window.removeEventListener("focusin", handle);
  };
};

/**
 * Escape and focus for the open Customise panel, which is no dialog and so
 * gets neither from the library. Escape calls `onDismiss`. The hook follows
 * the focus while the panel shows and returns the call that gives it back:
 * to the last place a person was outside Customise, which is where they
 * opened it from once the launcher handed the focus back.
 */
export const useDismiss = (onDismiss: () => void): (() => void) => {
  const outside = useRef<HTMLElement>(undefined);
  const giveBack = () => {
    // Focus inside the panel goes nowhere when the panel leaves the page.
    if (isInCustomise(document.activeElement)) outside.current?.focus();
  };
  const follow = useEffectEvent((target: EventTarget | null) => {
    if (target instanceof HTMLElement && !isInCustomise(target))
      outside.current = target;
  });
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (!closesCustomise(pressOf(event))) return;
    event.preventDefault();
    giveBack();
    onDismiss();
  });
  useEffect(() => {
    follow(document.activeElement);
    const stopKeys = onWindowKeyDown((event) => {
      handleKey(event);
    });
    const stopFocus = onFocusIn((target) => {
      follow(target);
    });
    return () => {
      stopKeys();
      stopFocus();
    };
  }, []);
  return giveBack;
};
