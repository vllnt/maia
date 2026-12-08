import { ListOrdered, MessageCircleQuestion } from "lucide-react";

import type { TurnState } from "../..";

import { STATE_CHIP } from "./row";

/** Where a state chip jumps: the card that waits for the person, or the messages queued behind the turn. */
export type ChipJump = "queue" | "turn";

/** A chip the conversation's own state shows, with where it jumps. */
export type StateChip = {
  readonly jump: ChipJump;
  readonly label: string;
};

/** What the chip calls the turn's wait for the person. */
const WAIT_LABELS = {
  approval: "Approval for you",
  plan: "Plan for you",
  question: "Question for you",
} as const;

/**
 * The chips a conversation's turn and queue show: a question or an approval
 * that waits for the person, then the messages queued behind the turn. A
 * Session with neither shows none.
 */
export const stateChipsOf = (
  turn: TurnState,
  queued: number,
): readonly StateChip[] => [
  ...(turn.kind === "question"
    ? [
        {
          jump: "turn" as const,
          label: WAIT_LABELS[turn.wait?.kind ?? "question"],
        },
      ]
    : []),
  ...(queued === 0
    ? []
    : [{ jump: "queue" as const, label: `${String(queued)} queued` }]),
];

const ICONS = { queue: ListOrdered, turn: MessageCircleQuestion };

/** The state chips, each jumping to what it names. */
export const StateChips = ({
  chips,
  onJump,
}: {
  readonly chips: readonly StateChip[];
  readonly onJump: (jump: ChipJump) => void;
}) =>
  chips.map(({ jump, label }) => {
    const Icon = ICONS[jump];
    return (
      <button
        className={STATE_CHIP}
        key={jump}
        onClick={() => {
          onJump(jump);
        }}
        type="button"
      >
        <Icon
          aria-hidden="true"
          className="size-3.5 shrink-0"
          strokeWidth={1.5}
        />
        <span className="truncate">{label}</span>
      </button>
    );
  });
