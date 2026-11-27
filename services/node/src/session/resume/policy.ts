/** The span the per-Session cap counts over: a rolling hour. */
export const AUTO_RESUME_WINDOW_MILLISECONDS = 60 * 60 * 1000;

/** The actor of a turn the Node sends itself; the cap counts the turns this actor sent. */
export const AUTO_RESUME_ACTOR_ID = "node";

/** Names the cut turn, so one cut turn gets at most one resume. */
export const autoResumeCommandId = (cutTurnId: string): string =>
  `auto-resume.${cutTurnId}`;

/** The most approved actions a note lists; it says when there are more. */
export const MAX_NOTE_ACTIONS = 5;

/** The most characters of one action a note quotes. */
export const MAX_NOTE_ACTION_CHARACTERS = 200;

/**
 * How long before a start the release of an update's hold may lie for the
 * start to name the update as what cut a turn. The update restarts the Node
 * right after it releases the holds; a slower restart, such as one after a
 * rollback, still falls inside it.
 */
export const UPDATE_RESTART_WINDOW_MILLISECONDS = 10 * 60 * 1000;
