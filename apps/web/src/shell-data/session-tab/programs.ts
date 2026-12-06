import type { Session } from "@maiaos/protocol";
import { readEveryPage } from "@maiaos/sdk/browser/effect";
import { Clock, Effect, Option } from "effect";

import { type Connection, type Fault, readNode } from "../../connection";
import type { SessionTabReading } from "../../preview-shell/session-tab";
import { readPlacement } from "../machines";

/** A part the Node refused, or one not asked, stays absent, never a made-up value. */
const optional = <TValue>(
  asked: boolean,
  read: Effect.Effect<TValue, Fault, Connection>,
) =>
  asked
    ? read.pipe(Effect.option, Effect.map(Option.getOrUndefined))
    : Effect.undefined;

/** The direct Maia children (`session.list` with `parentSessionId`), every page up to the SDK's bound. */
const readChildren = (parentSessionId: string) =>
  readEveryPage((afterCursor) =>
    readNode((client, options) =>
      client.listSessions(
        { ...(afterCursor && { afterCursor }), limit: 100, parentSessionId },
        options,
      ),
    ),
  );

/** The parts side by side; the Node reads Git and the diff of a Session with a worktree alone. */
const readParts = ({ executor, id: sessionId, worktree }: Session) =>
  Effect.all(
    {
      children: optional(true, readChildren(sessionId)),
      diff: optional(
        worktree !== undefined,
        readNode((client, o) =>
          client.diffSession({ sessionId, stat: true }, o),
        ),
      ),
      git: optional(
        worktree !== undefined,
        readNode((client, o) =>
          client.call("session.git.status", { sessionId }, o),
        ),
      ),
      placement: optional(
        executor !== undefined,
        readPlacement(executor?.kind ?? ""),
      ),
    },
    { concurrency: "unbounded" },
  );

/** One read of the Session tab: the record, then its parts; a refused part leaves the rest, a refused record fails the read. */
export const readSessionTab = (
  sessionId: string,
): Effect.Effect<SessionTabReading, Fault, Connection> =>
  Effect.gen(function* () {
    const shown = yield* readNode((client, options) =>
      client.showSession({ sessionId }, options),
    );
    const parts = yield* readParts(shown.session);
    const now = yield* Clock.currentTimeMillis;
    return { ...parts, now };
  });
