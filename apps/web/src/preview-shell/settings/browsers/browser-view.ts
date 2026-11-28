import { formatInstant, type PanelSession, relativeText } from "..";

export type BrowserRow = {
  readonly active: string;
  readonly current: boolean;
  readonly name: string;
  readonly sessionId: string;
};

/** What a row of the list says: the browser on its device, and when it last acted. */
export const browserRow = (session: PanelSession, now: number): BrowserRow => ({
  active: session.current
    ? "Active now"
    : `Last active ${relativeText(session.lastActiveAt, now) ?? formatInstant(session.lastActiveAt)}`,
  current: session.current,
  name: `${session.browser} on ${session.device}`,
  sessionId: session.sessionId,
});
