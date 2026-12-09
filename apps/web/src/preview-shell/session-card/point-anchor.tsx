"use client";

import { type ReactNode, useId } from "react";

import { createPortal } from "react-dom";

/** A place in the viewport, in CSS pixels, as a pointer event gives it. */
export type Point = { readonly x: number; readonly y: number };

/**
 * Where a context menu opens: the pointer's place on a right-click. The
 * menu key and Shift+F10 give no place (Chromium reports their button as
 * -1; an engine with no place reports 0, 0), so that menu sits at its row.
 */
export const contextPointOf = (
  event: Pick<MouseEvent, "button" | "clientX" | "clientY">,
): Point | undefined =>
  event.button < 0 || (event.clientX === 0 && event.clientY === 0)
    ? undefined
    : { x: event.clientX, y: event.clientY };

/** The selector a popup's `anchor` takes to find the mark with this id. */
export const pointAnchorOf = (id: string): string =>
  `[data-point-anchor="${CSS.escape(id)}"]`;

/**
 * A popup's anchor at a point: a zero-size mark there, and the selector the
 * popup's `anchor` takes. The popup's own placement flips and shifts it to
 * stay in the viewport. The mark sits on the page's body, where no row's
 * containment or transform moves it. With no point there is neither, and
 * the popup sits at its trigger.
 */
export const usePointAnchor = (
  point: Point | undefined,
): { readonly anchor?: string; readonly mark: ReactNode } => {
  const id = useId();
  if (point === undefined) return { mark: null };
  return {
    anchor: pointAnchorOf(id),
    mark: createPortal(
      <span
        aria-hidden="true"
        className="pointer-events-none fixed size-0"
        data-point-anchor={id}
        style={{ left: point.x, top: point.y }}
      />,
      document.body,
    ),
  };
};
