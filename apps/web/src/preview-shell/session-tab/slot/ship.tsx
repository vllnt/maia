"use client";

import { cn } from "@vllnt/ui";

import { META_TEXT, PAD_X } from "../../dock";
import { changeSlot, FlowDialog, FlowOutcome } from "../../node-flow";
import type { FlowState } from "../../skills";

/** The Session a ship commits, pushes and opens or updates a pull request for (`session.git.ship.*`). */
export type ShipRequest = { readonly sessionId: string };

export const sessionShip = changeSlot<ShipRequest>(
  "This page is not connected to a Node, so it cannot ship a Session.",
);

const BUSY: Partial<Record<FlowState["step"], string>> = {
  confirming: "Shipping…",
  previewing: "Asking the Node…",
};

/** What the Ship action reads on its button: busy words while the Node works. */
export const shipLabelOf = (step: FlowState["step"]): string =>
  BUSY[step] ?? "Ship";

/** The Node's answer under the Branch section: the pull request it shipped to, or why it refused. */
export const ShipOutcome = ({
  flow,
}: {
  readonly flow: ReturnType<typeof sessionShip.useChange>;
}) => (
  <>
    <FlowOutcome className={cn(PAD_X, "pt-1")} state={flow.state} />
    <FlowDialog controls={flow} label="Ship" />
  </>
);

/** The Branch section's action: asks the Node what shipping this Session would do; nothing changes before the person confirms. */
export const ShipButton = ({
  className,
  flow,
  sessionId,
}: {
  readonly className: string;
  readonly flow: ReturnType<typeof sessionShip.useChange>;
  readonly sessionId: string;
}) => {
  const label = shipLabelOf(flow.state.step);
  return (
    <button
      className={cn(META_TEXT, className)}
      disabled={label !== "Ship"}
      onClick={() => {
        flow.ask({ sessionId });
      }}
      type="button"
    >
      {label}
    </button>
  );
};
