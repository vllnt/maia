import type { ConversationTurn } from "@maiaos/client-core/session-view";

/**
 * Whether a turn renders the same as before. The SDK reducer keeps every
 * item a frame did not touch, so comparing items by identity finds the one
 * turn a frame changed, and the conversation re-renders that turn alone.
 */
export const sameTurn = (
  before: ConversationTurn,
  after: ConversationTurn,
): boolean =>
  before.turnId === after.turnId &&
  before.status === after.status &&
  before.input === after.input &&
  before.responseText === after.responseText &&
  before.failureReason === after.failureReason &&
  before.items.length === after.items.length &&
  before.items.every((item, index) => item === after.items[index]);

/** Whether a turn holds an approval, the item its actions can change. */
const hasApproval = ({ items }: ConversationTurn): boolean =>
  items.some(({ item }) => item.kind === "approval_request");

type TurnEntryProps<TActions> = {
  readonly actions?: TActions;
  readonly agent: string;
  readonly turn: ConversationTurn;
};

/**
 * Whether a turn entry renders the same as before. Its actions (the busy
 * flag) reach approval items, so a turn without one ignores them and a busy
 * flip re-renders the approval items, not the rest.
 */
export const sameTurnEntry = <TActions>(
  before: TurnEntryProps<TActions>,
  after: TurnEntryProps<TActions>,
): boolean =>
  before.agent === after.agent &&
  sameTurn(before.turn, after.turn) &&
  (before.actions === after.actions || !hasApproval(after.turn));
