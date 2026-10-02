#pragma once

/* Event kinds. FINAL, ERROR and CANCELLED are terminal. */
enum {
  MAIA_DICTATION_LEVEL = 0,
  MAIA_DICTATION_PARTIAL = 1,
  MAIA_DICTATION_FINAL = 2,
  MAIA_DICTATION_ENDED_SILENCE = 3,
  MAIA_DICTATION_ENDED_LIMIT = 4,
  MAIA_DICTATION_ERROR = 5,
  MAIA_DICTATION_CANCELLED = 6
};

/* ERROR codes. */
enum {
  MAIA_DICTATION_PERMISSION_DENIED = 1,
  MAIA_DICTATION_NO_MICROPHONE = 2,
  MAIA_DICTATION_ENGINE_UNAVAILABLE = 3,
  MAIA_DICTATION_LANGUAGE_UNSUPPORTED = 4
};

/*
 * `level` is the input level from 0 to 1 for LEVEL. `text` is UTF-8 for
 * PARTIAL and FINAL, valid only during the call, and NULL otherwise. `code`
 * is set for ERROR. The callback runs on a private serial queue and must not
 * call back into this API.
 */
typedef void (*maia_dictation_event)(void *context, int kind, int code,
                                     double level, const char *text);

/*
 * Starts one on-device session from the default microphone. A NULL `locale`
 * follows the system language. Recognition never falls back to a server and
 * no audio is written anywhere. Returns 1 when started: `event` then runs
 * until exactly one terminal event and never after it. Returns 0, without
 * calling `event`, when a session is already running.
 *
 * Listening ends by itself 2 seconds after the last new words (8 seconds
 * when nothing was heard) or after 60 seconds, with ENDED_SILENCE or
 * ENDED_LIMIT; FINAL follows.
 */
int maia_dictation_start(const char *locale, void *context,
                         maia_dictation_event event);

/* Stops listening; the session then reports FINAL. */
void maia_dictation_finish(void);

/* Ends the session at once with CANCELLED; any transcript is dropped. */
void maia_dictation_cancel(void);

#ifdef MAIA_DICTATION_FIXTURE
/*
 * Test-only: the same session fed from an audio file at real-time pace
 * instead of the microphone; ENDED_SILENCE marks the end of the file. The
 * production build does not compile it.
 */
int maia_dictation_start_file(const char *locale, const char *path,
                              void *context, maia_dictation_event event);
#endif
