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
