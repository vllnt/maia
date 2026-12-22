"use client";

import { type ReactNode, useMemo } from "react";

import type { RailSection } from "../document";
import { useCustomize } from "../use-customize";

import { WidgetSlot } from "./widget-slot";

/**
 * What a person's document says about the rail, as the props the rail
 * takes: the organisation rows to show, in order, and the widget slots
 * (empty slots render nothing). The rail itself stays a renderer that knows
 * no document. `onOpen` is the frame's navigation: a widget row opens its
 * page through it, with no page load; absent, the rows are plain links.
 */
export const useRailCustom = (
  onOpen?: (path: string) => void,
): {
  readonly orgSections: readonly RailSection[];
  readonly widgets: { readonly foot: ReactNode; readonly top: ReactNode };
} => {
  const { hidden, sections } = useCustomize().config.layout.rail;
  const orgSections = useMemo(
    () => sections.filter((section) => !hidden.includes(section)),
    [hidden, sections],
  );
  const open = onOpen === undefined ? {} : { onOpen };
  return {
    orgSections,
    widgets: {
      foot: <WidgetSlot slot="rail-foot" {...open} />,
      top: <WidgetSlot slot="rail" {...open} />,
    },
  };
};
