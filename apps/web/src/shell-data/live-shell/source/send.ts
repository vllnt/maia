import type { Effect } from "effect";

import type { Connection, Retriable } from "../../../connection";
import {
  pathOf,
  type QueuePort,
  type Route,
  type ShellSource,
  type StartedSession,
} from "../../../preview-shell";
import type { SendOutcome } from "../../../preview-shell/conversation";
import { type LiveSnapshot, resultLineOf, targetOf } from "../..";
import {
  changeQueued,
  messageTo,
  queuedText,
  type Sent,
  tellingFailure,
} from "../../send";

import { type Runner, runWithOutcome, tellingDone } from "./ports";

type BackgroundStart = Omit<StartedSession, "dismiss">;

/** The last Session a background start opened, kept for the page's "Started … · Open". */
export type StartedState = {
  readonly clear: () => void;
  readonly set: (started: BackgroundStart) => void;
  readonly value?: BackgroundStart;
};

/** How the Node took a message, for the bubble: a start started a turn. */
export const deliveryOf = (
  sent: Sent,
): Extract<SendOutcome, { readonly status: "accepted" }> => {
  if (typeof sent === "string") return { delivery: sent, status: "accepted" };
  return "delivery" in sent
    ? { ...sent, status: "accepted" }
    : { delivery: "started", status: "accepted" };
};

/** Where the page goes after a message started a Session from a New Session page; nowhere otherwise. */
export const routeAfter = (route: Route, value: unknown): Route | undefined =>
  route.kind === "new-session" &&
  typeof value === "object" &&
  value !== null &&
  "sessionId" in value &&
  typeof value.sessionId === "string"
    ? {
        kind: "session",
        projectId: route.projectId,
        sessionId: value.sessionId,
        workspaceId: route.workspaceId,
      }
    : undefined;

/** The queue over the composer: each change says whether the Node made it, then the page reads again; an edit first reads the whole text. */
export const queuePortOf = (runner: Runner): QueuePort => ({
  change: (_on, { change, queued }, onOutcome) => {
    runWithOutcome(runner)(
      changeQueued({ revision: queued.revision, turnId: queued.id }, change),
      onOutcome,
    );
  },
  text: (_on, turnId, onText) => {
    runner.command.run(
      tellingFailure(
        tellingDone(queuedText(turnId), (read) => {
          onText({ status: "done", ...read });
        }),
        ({ text }) => {
          onText({ status: "failed", text });
        },
      ),
    );
  },
});

/** What a send reaches: the page's runner and snapshot, where the page goes after a start, and the executor a start names. */
export type SendParts = Runner & {
  readonly executor?: string;
  readonly live: LiveSnapshot;
  /** Moves to an in-app address in place of this one (`useReplace`). */
  readonly replace: (href: string) => void;
  /** The last background start, and where the next one goes. */
  readonly started: StartedState;
};

type SendOptions = NonNullable<Parameters<ShellSource["send"]>[2]>;

/** Once the Node took a send, the page reads it again; a start in the background keeps the page on its next draft and says where the Session went, and any other start opens it. */
export const afterSend =
  ({ refresh, replace, started }: SendParts, on: Route, text: string) =>
  (background: boolean, value: unknown) => {
    refresh();
    const next = routeAfter(on, value);
    if (next === undefined) return;
    if (background) started.set({ route: next, title: resultLineOf(text) });
    else replace(pathOf(next));
  };

type SendProgram = Effect.Effect<Sent, Retriable<Sent>, Connection>;

/** A refused send in the Node's words, with the Retry that runs the same write again (`again`) under its first command id. */
export const refusedOf = (
  { again, text, unanswered }: Retriable<Sent>,
  run: (program: SendProgram) => void,
): SendOutcome => ({
  retry: () => {
    run(again);
  },
  status: "failed",
  text,
  ...(unanswered === true ? { unanswered } : {}),
});

/** A send's runner: `onOutcome` hears how the Node took each run, and `after` hears each success. */
const sendRunOf = (
  command: Runner["command"],
  after: ReturnType<typeof afterSend>,
  { onOutcome, start }: SendOptions,
) => {
  const run = (program: SendProgram) => {
    command.run(
      tellingDone(
        tellingFailure(program, (failure) => {
          onOutcome?.(refusedOf(failure, run));
        }),
        (sent) => {
          onOutcome?.(deliveryOf(sent));
        },
      ),
      (value) => {
        after(start?.background === true, value);
      },
    );
  };
  return run;
};

/** Sends a message on a route: a turn of the Session it reaches, queued or steering by `mode`, or the Sessions `start` names. */
export const sendWith =
  (parts: SendParts): ShellSource["send"] =>
  (on, text, options = {}) => {
    const { command, executor, live } = parts;
    const reached = targetOf(on, live);
    if (reached === undefined || text.trim() === "") return false;
    const { attachments = [], mode = "queue", start } = options;
    const run = sendRunOf(command, afterSend(parts, on, text), options);
    run(
      messageTo(reached, text, {
        attachments,
        mode,
        starts: start?.starts ?? [executor === undefined ? {} : { executor }],
      }),
    );
    return true;
  };
