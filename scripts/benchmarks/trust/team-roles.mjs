import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { verifiedKpi } from "../harness/verified-story.mjs";
import { at } from "../onboarding/drive.mjs";

/**
 * The team-roles story (id.team): on a set-up Node with no bot, the story's
 * verifier (`stories/verifiers/team-roles.mjs`) adds a reader bot and an
 * operator bot through the public CLI, calls the Node's MCP endpoint with
 * each bot's token, and revokes the reader, reading the bots, the receipts
 * and the inbox at each step.
 *
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/**
 * The Node's loopback origin, from the connection descriptor in the
 * fixture's runtime folder (`[runtime] root`), which the serve-the-panel
 * page tells a person to read.
 * @param {string} root @returns {string}
 */
export const nodeOrigin = (root) => {
  const found = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => join(root, name, "connection.json"))
    .filter((path) => existsSync(path));
  const [descriptor] = found;
  if (found.length !== 1 || descriptor === undefined)
    throw new Error(
      `${String(found.length)} connection descriptors in the Node's runtime folder, not 1`,
    );
  const origin = at(JSON.parse(readFileSync(descriptor, "utf8")), [
    "endpoint",
    "origin",
  ]);
  if (
    typeof origin !== "string" ||
    !/^http:\/\/127\.0\.0\.1:\d+$/u.test(origin)
  )
    throw new Error("the connection descriptor names no loopback origin");
  return origin;
};

/**
 * The team-roles KPI: each run on its own fresh root. The clock (`team`)
 * runs from reading the Node's origin to the verifier's pass.
 */
export const teamRoles = verifiedKpi({
  act: (/** @type {Ready} */ { fixture }) =>
    Promise.resolve({ ["MAIA_BENCH_NODE_ORIGIN"]: nodeOrigin(fixture.root) }),
  note: "each run is a fresh, set-up Node; the story's verifier adds a reader bot and an operator bot after a preview each, calls the Node's MCP endpoint with each bot's token through curl, and revokes the reader, reading the bots, the receipts and the inbox at each step",
  series: "team",
  story: "team-roles",
});
