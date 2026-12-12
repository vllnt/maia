/**
 * The text projection of a UI spec: each component as one line, a child's
 * line indented under its parent's, for a terminal, a log or a screen
 * reader summary.
 */

import type { UI_SPEC_CATALOG, UiSpec } from "@maiaos/protocol";

/** One lane of the Tasks board. */
export type Lane =
  (typeof UI_SPEC_CATALOG.components.TaskLane.props.lane)[number];

/** Each lane's title, in the words the board shows. */
export const LANE_TITLES: Readonly<Record<Lane, string>> = {
  backlog: "Backlog",
  cancelled: "Cancelled",
  done: "Done",
  ["in-progress"]: "In progress",
  ["in-review"]: "In review",
  triage: "Triage",
};

type Element = UiSpec["elements"][string];

/** The line one element shows; the switch covers every catalog component. */
export const lineOf = (element: Element): string => {
  switch (element.type) {
    case "TaskBoard":
      return "Tasks board";
    case "TaskLane":
      return `${LANE_TITLES[element.props.lane]} lane`;
  }
};

const linesOf = (spec: UiSpec, key: string, depth: number): string[] => {
  const element = spec.elements[key];
  if (element === undefined) return [];
  return [
    `${"  ".repeat(depth)}${lineOf(element)}`,
    ...element.children.flatMap((child) => linesOf(spec, child, depth + 1)),
  ];
};

/** The whole spec as text, from its root down. */
export const textOf = (spec: UiSpec): string =>
  linesOf(spec, spec.root, 0).join("\n");
