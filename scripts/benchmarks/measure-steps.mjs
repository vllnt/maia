import { wholeHistory } from "./history-pages.mjs";
import { answerOf, cli, createSession, recordTime } from "./measure-node.mjs";
import { at } from "./onboarding-drive.mjs";

/**
 * The steps that more than one story KPI takes, kept out of `measure.mjs` so a
 * story's own KPI module (`stories/kpis/<id>.mjs`) can use them without
 * importing `measure.mjs`, which loads it.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Product} Product
 * @typedef {import("./measure-node.mjs").Ready} Ready
 */

export const STAND_IN = "codex-cli (stand-in agent)";

export const KUMQUAT = "Reply with the single word kumquat.";

/** Runs `count` steps in order. @template T @param {number} count @param {(index: number) => Promise<T>} step @returns {Promise<T[]>} */
export const repeat = (count, step) =>
  Array.from({ length: count }).reduce(
    (/** @type {Promise<T[]>} */ previous, _value, index) =>
      previous.then(async (done) => [...done, await step(index)]),
    Promise.resolve(/** @type {T[]} */ ([])),
  );

/**
 * One field of every sample.
 * @template T @template {keyof T} K
 * @param {ReadonlyArray<T>} samples @param {K} key
 * @returns {Array<T[K]>}
 */
export const pick = (samples, key) => samples.map((sample) => sample[key]);

/** A Session with a first message, once it has answered. @param {Ready} ready */
export const answeredSession = async (ready) => {
  const { session } = await createSession(ready, KUMQUAT);
  await recordTime(ready.fixture, session, answerOf());
  return session;
};

/** The options of `readyNode` for an installed build. @param {Product | undefined} product */
export const productOf = (product) =>
  product === undefined ? {} : { product };

/** The rows of a list the CLI printed. @param {unknown} reply @returns {ReadonlyArray<Record<string, unknown>>} */
const itemsOf = (reply) => /** @type {never} */ (at(reply, ["items"]) ?? []);

/**
 * A Session's whole transcript (`wholeHistory`), as roles and texts.
 * @param {Guarded} fixture @param {string} id
 */
const saidIn = async (fixture, id) => {
  const messages =
    await /** @type {Promise<ReadonlyArray<Record<string, unknown>>>} */ (
      wholeHistory(id, (arguments_) => cli(fixture, [...arguments_]))
    );
  return messages.map(({ role, text }) => ({ role, text }));
};

/**
 * What a restart must keep, read right before the stop: each Project's ID
 * and name, each Session's ID, and each Session's whole transcript, as
 * roles and texts.
 * @param {Guarded} fixture
 */
export const heldBefore = async (fixture) => {
  const [projects, listed] = await Promise.all([
    cli(fixture, ["project", "list"]),
    cli(fixture, ["session", "list", "--all", "--limit", "100"]),
  ]);
  const sessions = itemsOf(listed).map(({ id }) => String(id));
  const histories = await Promise.all(
    sessions.map((id) => saidIn(fixture, id)),
  );
  return {
    histories: Object.fromEntries(
      sessions.map((id, index) => [id, histories[index]]),
    ),
    projects: itemsOf(projects).map(({ id, name }) => ({ id, name })),
    sessions,
  };
};
