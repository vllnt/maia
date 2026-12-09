import { ListOrdered } from "lucide-react";

import { STATE_CHIP } from "./row";

/** Where a state chip jumps: the messages queued behind the turn. */
export type ChipJump = "queue";

/** A chip the conversation's own state shows, with where it jumps. */
export type StateChip = {
  readonly jump: ChipJump;
  readonly label: string;
};

/**
 * The chips a conversation's queue shows: the messages queued behind the
 * turn. A request that waits for the person shows as its own card in the
 * transcript, so it adds no chip.
 */
export const stateChipsOf = (queued: number): readonly StateChip[] =>
  queued === 0 ? [] : [{ jump: "queue", label: `${String(queued)} queued` }];

/** The state chips, each jumping to what it names. */
export const StateChips = ({
  chips,
  onJump,
}: {
  readonly chips: readonly StateChip[];
  readonly onJump: (jump: ChipJump) => void;
}) =>
  chips.map(({ jump, label }) => (
    <button
      className={STATE_CHIP}
      key={jump}
      onClick={() => {
        onJump(jump);
      }}
      type="button"
    >
      <ListOrdered
        aria-hidden="true"
        className="size-3.5 shrink-0"
        strokeWidth={1.5}
      />
      <span className="truncate">{label}</span>
    </button>
  ));
