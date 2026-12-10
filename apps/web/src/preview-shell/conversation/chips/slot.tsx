import { createContext, type ReactNode, use } from "react";

/**
 * The text `/goal` typed for a Session's goal sheet; each `/goal` is a new
 * object, so the sheet opens once per command. Empty opens the current goal.
 */
export type GoalDraft = { readonly sessionId: string; readonly text: string };

/** The chips the live side shows for a Session, such as its goal, opened on a `/goal` draft. */
type SessionChipsOf = (sessionId: string, draft?: GoalDraft) => ReactNode;

const SessionChipsContext = createContext<SessionChipsOf | undefined>(
  undefined,
);

/**
 * Hands the conversation the chips that read the Node: the frame pages
 * reach no connection, so the live provider above them brings these.
 */
export const SessionChipsProvider = ({
  children,
  chipsOf,
}: {
  readonly children: ReactNode;
  readonly chipsOf: SessionChipsOf;
}) => <SessionChipsContext value={chipsOf}>{children}</SessionChipsContext>;

/** The live chips of the Session a chat shows; none without a Session or outside a Node's page. */
export const useSessionChips = (
  sessionId: string | undefined,
  draft?: GoalDraft,
): ReactNode => {
  const chipsOf = use(SessionChipsContext);
  if (sessionId === undefined || chipsOf === undefined) return undefined;
  return draft?.sessionId === sessionId
    ? chipsOf(sessionId, draft)
    : chipsOf(sessionId);
};
