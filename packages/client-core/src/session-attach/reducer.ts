/**
 * The one Session attach reducer lives in `@maiaos/sdk`, because the public
 * CLI renders with it too; Desktop and mobile take it from here unchanged.
 */
export {
  initialSessionAttachView,
  isNewSessionRecord,
  MAX_SESSION_VIEW_TURN_ITEMS,
  MAX_SESSION_VIEW_TURNS,
  reduceSessionAttach,
  sessionAttachCursor,
  type SessionAttachView,
  sessionItemText,
  type SessionViewEnd,
  type SessionViewItem,
  type SessionViewTurn,
} from "@maiaos/sdk";
