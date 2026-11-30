/** Where a Session stands, as `session.show` reads it. */
type Standing = { readonly revision: string; readonly state: string };

/** How a test stops a Session: read it (`session.show`), and stop it at a revision (`session.stop`). */
export type SessionStopper = {
  readonly show: (attempt: number) => Promise<Standing>;
  readonly stop: (revision: string, attempt: number) => Promise<unknown>;
};

/** States in which a Session is over: the Node refuses to stop a stopped one. */
const ENDED: ReadonlySet<string> = new Set(["failed", "stopped"]);

/**
 * Stops a Session a test started; a Session already over stays as the
 * Node left it. A turn that settles
 * between the read and the stop moves the Session's revision, and the Node
 * refuses the stop; the Session is then read again, and stopped at its new
 * revision once, unless it ended meanwhile. A second refusal, or one at an
 * unchanged revision, fails the teardown.
 */
export const stopUnlessEnded = async ({ show, stop }: SessionStopper) => {
  const first = await show(1);
  if (ENDED.has(first.state)) return;
  try {
    await stop(first.revision, 1);
  } catch (error) {
    const again = await show(2);
    if (ENDED.has(again.state)) return;
    if (again.revision === first.revision) throw error;
    await stop(again.revision, 2);
  }
};
