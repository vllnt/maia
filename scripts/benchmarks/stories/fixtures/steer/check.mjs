import { expect, read, sessions } from "../../verify.mjs";

/**
 * The steer fixture's check with the stand-in agent, which edits no
 * repository: the first direction holds the turn ("Hold: …") and the
 * second, the steer, asks for the second fix. The check refuses the run
 * unless every Session's last answer took the second fix, so a held
 * turn that ended on the first direction, or never ended, fails it. The
 * verifier runs it with `MAIA_BENCH_CLI` naming the Node's CLI.
 * @typedef {Readonly<{ role: string; text: string }>} Message
 */
const all = sessions();
expect(all.length > 0, "no Session took the steer");
all.forEach(({ id }) => {
  const { messages } = /** @type {{ messages: ReadonlyArray<Message> }} */ (
    /** @type {unknown} */ (read("session", "history", "read", id))
  );
  const answer = messages.findLast(({ role }) => role === "assistant");
  expect(
    answer?.text.startsWith("Steered: take the second fix") === true,
    `${id} did not take the second fix: ${String(answer?.text).slice(0, 120)}`,
  );
});
