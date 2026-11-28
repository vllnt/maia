export type { RailMark } from "./rail";
export { railMarkOf } from "./rail";

import type { SessionStatus } from "./model";

/** The dot before a row of the Sessions panel. */
export type PanelDot = "attention" | "done" | "failed" | "open";

export const panelDotOf = (status: SessionStatus): PanelDot => {
  switch (status) {
    case "done":
      return "done";

    case "failed":
      return "failed";

    case "needs-you":
      return "attention";

    case "idle":
    case "running":
    case "unread":
      return "open";
  }
};
