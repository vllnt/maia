import type { SessionShowResult } from "@maiaos/sdk";

import { cell, formatRows, tab } from "../../command-line/emit/index.js";

type HeldSession = Pick<
  SessionShowResult["session"],
  "heldTaskCount" | "heldTasks" | "id"
>;

const HELD_HEADERS = [
  "SESSION",
  "HELD TASK",
  "STATE",
  "CLAIMED",
  "LEASE UNTIL",
  "TITLE",
];

/** For a Session that holds more than the Node listed, the command that lists them all. */
const moreLines = (sessions: readonly HeldSession[]): string =>
  sessions
    .filter(
      (session) =>
        (session.heldTaskCount ?? 0) > (session.heldTasks?.length ?? 0),
    )
    .map(
      (session) =>
        `more held by ${session.id}: maia board tasks list --session ${session.id}\n`,
    )
    .join("");

/**
 * The board tasks each Session holds, newest claim first, then the command
 * that lists the rest. Nothing when the Node reported no held tasks.
 */
export const formatHeldTasks = (sessions: readonly HeldSession[]): string => {
  const rows = sessions.flatMap((session) =>
    (session.heldTasks ?? []).map((task) => ({ session: session.id, task })),
  );
  const table =
    rows.length === 0
      ? ""
      : formatRows(
          rows,
          ({ session, task }) =>
            tab([
              session,
              task.id,
              task.state,
              task.claimedAt,
              task.leaseExpiresAt ?? "session-end",
              cell(task.title),
            ]),
          { empty: "", headers: HELD_HEADERS },
        );
  return `${table}${moreLines(sessions)}`;
};
