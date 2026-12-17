import {
  activeGrant,
  expect,
  latestTurn,
  read,
  sessions,
  settledNode,
  verify,
} from "../verify.mjs";

/**
 * The quick start's first Session went through what `maia setup --yes`
 * made (getting-started/quick-start.mdx): its turn answered with text, it
 * belongs to a Project the Node lists, and it runs on an enabled account
 * that holds an active grant to that Project.
 * @param {import("../verify.mjs").Row} session
 */
const setUpSession = (session) => {
  const { executor, id, projectId } = session;
  const { responseText } = /** @type {{ responseText?: string }} */ (
    latestTurn(session, true)
  );
  expect((responseText ?? "").trim() !== "", `${id} has no answer with text`);
  expect(
    read("project", "list").items.some((project) => project.id === projectId),
    `${id} belongs to no Project the Node lists`,
  );
  const connection = executor?.connectionId;
  expect(
    read("connection", "list").items.some(
      ({ connectionId, state }) =>
        connectionId === connection && state === "enabled",
    ),
    `${id} runs on no enabled account`,
  );
  expect(
    activeGrant(connection, /** @type {string} */ (projectId)),
    `${id}'s account holds no active grant to its Project`,
  );
};

verify(import.meta.url, () => {
  settledNode();
  sessions().forEach(setUpSession);
});
