import { createContext, type ReactNode, use } from "react";

/** The chips the live side shows for a Session, such as its goal. */
type SessionChipsOf = (sessionId: string) => ReactNode;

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
export const useSessionChips = (sessionId: string | undefined): ReactNode => {
  const chipsOf = use(SessionChipsContext);
  return sessionId === undefined || chipsOf === undefined
    ? undefined
    : chipsOf(sessionId);
};
