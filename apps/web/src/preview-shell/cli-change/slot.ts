import { changeSlot } from "../node-flow";
import type { DetectedCli } from "../settings";

/** What a CLI row offers: install a CLI that is missing, or update one the Node proposes a newer release for. */
export type CliChange = NonNullable<DetectedCli["change"]>;

/** One CLI install or update a row asks the Node for (`harness.install.*`, `harness.update.*`). */
export type CliChangeRequest = {
  readonly change: CliChange;
  readonly executorId: string;
};

export const cliChange = changeSlot<CliChangeRequest>(
  "This page is not connected to a Node, so it cannot install a CLI.",
);
