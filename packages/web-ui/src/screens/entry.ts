import type { ReactNode } from "react";

/**
 * One screen of the panel: the label the navigation shows and the component
 * that renders for `?screen=<id>`.
 */
export type ScreenEntry = {
  readonly id: string;
  readonly label: string;
  readonly screen: () => ReactNode;
};

/**
 * The entries of every feature area as one list, in the order given. An entry
 * whose id an earlier area already holds replaces it and keeps its place, so
 * an area takes over a screen without editing the area that had it.
 */
export const composeScreens = (
  areas: readonly (readonly ScreenEntry[])[],
): readonly ScreenEntry[] => [
  ...areas
    .flat()
    .reduce(
      (byId, entry) => byId.set(entry.id, entry),
      new Map<string, ScreenEntry>(),
    )
    .values(),
];
