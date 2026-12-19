import {
  activeGrant,
  expect,
  latestTurn,
  read,
  run,
  sessions,
  settledNode,
  verify,
} from "../verify.mjs";

/** The executor the onboarding drive asks for: the stand-in is a Codex CLI. */
const STAND_IN = "codex-cli";

/** The exit of `maia session wait` when its timeout ends first. */
const WAIT_DEADLINE = 74;

/**
 * Waits up to a minute for each Session to go idle. The drive runs the
 * verifier at the first answer, which the Node records before the turn
 * ends. A wait that timed out leaves the judgment to `settledNode`; any
 * other failed wait fails the story.
 */
const idleSessions = () => {
  sessions().forEach(({ id }) => {
    const { body, status } = run([
      "session",
      "wait",
      id,
      "--activity",
      "idle",
      "--timeout",
      "60s",
    ]);
    expect(
      (status === 0 || status === WAIT_DEADLINE) && body?.ok === true,
      `maia session wait ${id} failed (exit ${String(status)})`,
    );
  });
};

/** The account is an enabled one of the stand-in's executor. @param {unknown} connection */
const standInAccount = (connection) =>
  /** @type {ReadonlyArray<{ connectionId?: unknown; executor?: unknown; state?: unknown }>} */ (
    read("connection", "list").items
  ).some(
    (account) =>
      account.connectionId === connection &&
      account.executor === STAND_IN &&
      account.state === "enabled",
  );

/**
 * The quick start's first Session went through what `maia setup` made
 * (getting-started/quick-start.mdx, step 3): its turn answered with text,
 * it belongs to a Project the Node lists, and it runs the stand-in's
 * executor on an enabled account of that executor, which holds an active
 * grant to that Project. The drive asks for the stand-in in place of the
 * quick start's harness, so the harness the Node reports for the turn must
 * be the executor the Session asked for, not merely one that answered.
 * @param {import("../verify.mjs").Row} session
 */
const setUpSession = (session) => {
  const { executor, id, projectId } = session;
  const { harness, responseText } =
    /** @type {{ harness?: string; responseText?: string }} */ (
      latestTurn(session, true)
    );
  expect((responseText ?? "").trim() !== "", `${id} has no answer with text`);
  expect(
    read("project", "list").items.some((project) => project.id === projectId),
    `${id} belongs to no Project the Node lists`,
  );
  expect(
    executor?.kind === STAND_IN,
    `${id} runs ${String(executor?.kind)}, not ${STAND_IN}`,
  );
  expect(
    harness === executor?.kind,
    `${id} answered on ${harness ?? "no harness the Node names"}, not the ${STAND_IN} it asked for`,
  );
  const connection = executor?.connectionId;
  expect(
    standInAccount(connection),
    `${id} runs on no enabled ${STAND_IN} account`,
  );
  expect(
    activeGrant(connection, /** @type {string} */ (projectId)),
    `${id}'s account holds no active grant to its Project`,
  );
};

verify(import.meta.url, () => {
  idleSessions();
  settledNode();
  sessions().forEach(setUpSession);
});
