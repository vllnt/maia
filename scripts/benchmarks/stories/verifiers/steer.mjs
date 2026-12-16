import {
  doneSessions,
  expect,
  fixture,
  latestTurn,
  read,
  verify,
} from "../verify.mjs";

/**
 * A `turn.send` receipt's listing and its result, which `receipt show`
 * gives beside the receipt: on the `native` path it names the running turn
 * that took the message (`sourceTurnId`).
 * @typedef {Readonly<{ items: ReadonlyArray<Readonly<{ commandId: string }>> }>} Sends
 * @typedef {Readonly<{ path?: string; sourceTurnId?: string }>} Sent
 * @typedef {import("../verify.mjs").Row} Row
 */

/** One `--json` read, in the shape the caller names. @template T @param {ReadonlyArray<string>} arguments_ @returns {T} */
const readAs = (arguments_) =>
  /** @type {T} */ (/** @type {unknown} */ (read(...arguments_)));

/**
 * The running turns a `--now` send steered: the receipt of each `turn.send`
 * on the `native` path names the turn that took the message. A message that
 * waits behind the turn has a receipt of its own queued turn, with no path,
 * so it never counts.
 * @returns {ReadonlySet<string | undefined>}
 */
const steeredTurns = () =>
  new Set(
    /** @type {Sends} */ (
      readAs(["receipt", "list", "--method", "turn.send", "--limit", "32"])
    ).items
      .map(
        ({ commandId }) =>
          /** @type {Readonly<{ result?: Sent }>} */ (
            readAs(["receipt", "show", commandId])
          ).result ?? {},
      )
      .filter(({ path }) => path === "native")
      .map(({ sourceTurnId }) => sourceTurnId),
  );

/** The id of a Session's newest turn. @param {Row} session */
const newestTurnId = (session) =>
  /** @type {Readonly<{ id?: string }>} */ (
    /** @type {unknown} */ (latestTurn(session))
  ).id;

/**
 * A steer reaches the running turn: no new turn exists, the send's receipt
 * names the running turn on the `native` path, and that turn then
 * completes. The fixture's check judges that the end result followed the
 * new direction.
 */
verify(import.meta.url, () => {
  fixture();
  const steered = steeredTurns();
  expect(
    doneSessions(1).some((session) => {
      const id = newestTurnId(session);
      return id !== undefined && steered.has(id);
    }),
    "no Session's running turn took the steer",
  );
});
