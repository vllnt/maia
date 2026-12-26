import { writeFile } from "node:fs/promises";

import { runProgram } from "../harness/measure-node.mjs";

/**
 * The node-settings story's help part, on `maia-node` itself: each
 * command group's `--help`, a leading `--json` before a group's command,
 * and both again over a `config.toml` that is no TOML, which a group's
 * help never reads and any other command refuses.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<{ code: number | null; stderr: string; stdout: string }>} Said what one `maia-node` command printed on each stream, and its exit code
 */

/**
 * `maia-node` with `words`, as the fixture runs its Node's program.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} words
 * @returns {Promise<Said>}
 */
const nodeSaid = async (fixture, words) => {
  const [program = "", ...rest] = fixture.nodeCommand;
  const { code, stderr, stdout } = await runProgram(fixture, [
    program,
    ...rest,
    ...words,
  ]);
  return { code, stderr, stdout };
};

/**
 * On a stopped Node: `maia-node release --help` and `maia-node state
 * --help`, then `maia-node --json release status` and `maia-node release
 * status --json`, over the file `base`; then `maia-node --json release
 * --help` and `maia-node --json release status` over `broken`. Leaves
 * `broken` in `config`.
 * @param {Guarded} fixture
 * @param {Readonly<{ base: string; broken: string; config: string }>} file
 */
export const groupHelp = async (fixture, { base, broken, config }) => {
  await writeFile(config, base);
  const groups = {
    release: await nodeSaid(fixture, ["release", "--help"]),
    state: await nodeSaid(fixture, ["state", "--help"]),
  };
  const leading = await nodeSaid(fixture, ["--json", "release", "status"]);
  const trailing = await nodeSaid(fixture, ["release", "status", "--json"]);
  await writeFile(config, broken);
  const help = await nodeSaid(fixture, ["--json", "release", "--help"]);
  const status = await nodeSaid(fixture, ["--json", "release", "status"]);
  return { broken: { help, status }, groups, leading, trailing };
};
