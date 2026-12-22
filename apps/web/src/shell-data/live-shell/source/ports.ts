import { Effect } from "effect";

import type { Connection, WriteFailure } from "../../../connection";
import { type Command, whenShown } from "../../../host";
import type {
  AttachmentPort,
  Route,
  ShellSource,
} from "../../../preview-shell";
import type { WriteOutcome } from "../../../preview-shell/conversation";
import {
  markRead,
  pinCurrent,
  renameCurrent,
  settingsCurrent,
  setUsageLimit,
  snoozeSession,
  unarchiveCurrent,
} from "../../../threads";
import {
  type LiveSnapshot,
  readMustRead,
  settleInbox,
  snoozeInbox,
  stopTurn,
  targetOf,
  transcriptIdOf,
} from "../..";
import {
  FILE_UNREAD,
  NO_SESSION_YET,
  readAttachedFile,
  readAttachmentPolicy,
  readFiles,
} from "../../attachments";
import { readConfirmation, respondToConfirmation } from "../../confirmations";
import type { Fork } from "../../control";
import { tellingFailure } from "../../send";

/** The page's command and its Node read, which every port runs through. */
export type Runner = {
  readonly command: Command<unknown>;
  readonly refresh: () => void;
};

type Edits = NonNullable<ShellSource["sessions"]>;

/** The fiber a Session's mark runs in, and the snapshot read that follows it. */
type MarkReader = {
  readonly fork: Fork;
  readonly refreshSnapshot: () => void;
};

/** `program`, telling `onDone` its value once it succeeds. */
export const tellingDone = <TValue, TFailure, TContext>(
  program: Effect.Effect<TValue, TFailure, TContext>,
  onDone: (value: TValue) => void,
) =>
  program.pipe(
    Effect.tap((value) =>
      Effect.sync(() => {
        onDone(value);
      }),
    ),
  );

/** `program`, telling `onRefused` its failure, which still fails the run, so the page's command shows the Node's words. */
const tellingRefusal = <TValue, TFailure, TContext>(
  program: Effect.Effect<TValue, TFailure, TContext>,
  onRefused: (failure: TFailure) => void,
) =>
  program.pipe(
    Effect.tapError((failure) =>
      Effect.sync(() => {
        onRefused(failure);
      }),
    ),
  );

/**
 * Runs one command that tells its caller how the Node took it, then reads
 * the Node again. The program tells both outcomes itself: `command.run`
 * answers its last run alone, and a later run must not leave this caller
 * waiting.
 */
export const runWithOutcome =
  ({ command, refresh }: Runner) =>
  <TFailure extends WriteFailure>(
    program: Effect.Effect<unknown, TFailure, Connection>,
    onOutcome?: (outcome: WriteOutcome) => void,
  ) => {
    command.run(
      tellingFailure(
        tellingDone(program, () => {
          onOutcome?.({ status: "done" });
          refresh();
        }),
        ({ text }) => {
          onOutcome?.({ status: "failed", text });
        },
      ),
    );
  };

/** Runs one command; a refusal tells `onFailed` the Node's words and stays the command's notice, and a success tells `onDone`, then the page reads the Node again. */
export const runTelling =
  ({ command, refresh }: Runner) =>
  (
    program: Effect.Effect<unknown, WriteFailure, Connection>,
    onFailed: (text: string) => void,
    onDone?: () => void,
  ) => {
    command.run(
      tellingRefusal(program, ({ text }) => {
        onFailed(text);
      }),
      () => {
        onDone?.();
        refresh();
      },
    );
  };

type Telling = ReturnType<typeof runTelling>;

/** The id of the Session whose transcript a route shows, over one snapshot. */
const sessionIdOf = (live: LiveSnapshot) => (on: Route) =>
  transcriptIdOf(targetOf(on, live));

/** Stops the running turn of the conversation a route shows (`stopTurn`). */
export const stopOf =
  (runner: Runner, live: LiveSnapshot): NonNullable<ShellSource["stop"]> =>
  (on, turnId, onOutcome) => {
    const id = sessionIdOf(live)(on);
    if (id === undefined) {
      onOutcome?.({ status: "failed", text: "Nothing runs here to stop." });
      return;
    }
    runWithOutcome(runner)(stopTurn(id, turnId), onOutcome);
  };

/** What a route's Session takes, and a reader for the files a person picks. */
export const attachmentPortOf = (
  fork: Fork,
  live: LiveSnapshot,
): Required<AttachmentPort> => {
  const idOf = sessionIdOf(live);
  return {
    file: (on, sha256, onFile) => {
      const id = idOf(on);
      if (id === undefined) onFile({ status: "failed", text: FILE_UNREAD });
      else fork(readAttachedFile(id, sha256), onFile);
    },
    policy: (on, onPolicy) => {
      const id = idOf(on);
      if (id === undefined)
        onPolicy({ status: "failed", text: NO_SESSION_YET });
      else fork(readAttachmentPolicy(id), onPolicy);
    },
    read: (files, onRead) => {
      fork(readFiles(files), onRead);
    },
  };
};

/** The next turn's model and effort: its caller hears the outcome, and the page reads the Node again either way. */
const settingsEditOf =
  ({ command, refresh }: Runner): Edits["settings"] =>
  (sessionId, change, { onDone, onFailed }) => {
    command.run(
      tellingRefusal(
        tellingDone(settingsCurrent(sessionId, change), () => {
          onDone();
          refresh();
        }),
        ({ text }) => {
          onFailed(text);
          refresh();
        },
      ),
    );
  };

/** Pin, Rename, Restore and the next turn's model and effort, each at the revision the Node holds now. */
export const sessionEditsOf = (
  runner: Runner,
  { fork, refreshSnapshot }: MarkReader,
  run: Telling,
): Edits => ({
  pin: (sessionId, pinned, onFailed) => {
    run(pinCurrent(sessionId, pinned), onFailed);
  },
  // Its own fiber, off the page's command: a Session in a hidden tab reads
  // unread until the person sees it, and a refused mark says nothing. The
  // mark changes the snapshot's unread state alone: reading the transcript
  // again would replace one the person is retrying.
  read: (sessionId) =>
    fork(
      Effect.ignore(Effect.andThen(whenShown, markRead(sessionId))),
      refreshSnapshot,
    ),
  rename: (sessionId, title, onFailed) => {
    run(renameCurrent(sessionId, title), onFailed);
  },
  settings: settingsEditOf(runner),
  snooze: (sessionId, until, { onDone, onFailed }) => {
    run(snoozeSession(sessionId, until), onFailed, onDone);
  },
  unarchive: (sessionId, onFailed) => {
    run(unarchiveCurrent(sessionId), onFailed);
  },
  usageLimit: ({ action, sessionId, turnId }, onFailed) => {
    run(setUsageLimit(sessionId, turnId, action), onFailed);
  },
});

/**
 * The Node's Inbox item commands: a bot proposal's read and answer
 * (`inbox.show`, `inbox.respond`), a must-read text, Done and Snooze.
 */
export const inboxPortOf = (
  fork: Fork,
  run: Telling,
): NonNullable<ShellSource["inbox"]> => ({
  confirm: (reply, onFailed, onDone) => {
    run(respondToConfirmation(reply), onFailed, onDone);
  },
  confirmation: (itemId, onRead) => {
    fork(readConfirmation(itemId), onRead);
  },
  read: (itemId, onText) => {
    fork(readMustRead(itemId), onText);
  },
  settle: (item, onFailed) => {
    run(settleInbox(item), onFailed);
  },
  snooze: (item, until, onFailed) => {
    run(snoozeInbox(item, until), onFailed);
  },
});
