"use client";

import { Component, type ReactNode } from "react";

type BoundaryProps = {
  readonly children: ReactNode;
  /** What shows once a screen failed to render; `retry` renders it again. */
  readonly fallback: (retry: () => void) => ReactNode;
};

type BoundaryState = { readonly failed: boolean };

/**
 * A screen that failed to render: the frame stays and the centre offers a
 * retry, as the route segments' `error.tsx` did. React has no error
 * boundary but a class; the screen keys it by address, so a move resets it.
 */
export class ScreenBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  override render() {
    return this.state.failed
      ? this.props.fallback(() => {
          this.setState({ failed: false });
        })
      : this.props.children;
  }
}
