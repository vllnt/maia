import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { cli, runProgram, strayProcesses, textAt } from "./measure-node.mjs";
import { at } from "./onboarding-drive.mjs";
import { noSandbox } from "./sandbox-story.mjs";
import {
  commitProject,
  confirmedAndResumed,
  refusedFirst,
} from "./session-worktrees-story.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The preview-stop story (sess.browser), on a default Node with the
 * stand-in as the signed-in agent. The Project names a setup script and a
 * dev command whose server never listens. Once a person confirmed the
 * setup, the story leases a port for the coding Session, starts its
 * preview, and stops the Session while the start waits for the server to
 * listen. The verifier reads what the start answered and whether a
 * process of the server still runs.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ code: number | null; error?: string }>} Exit a command's exit code and the error code it printed, if any
 */

/** A plainly fake word the dev server's processes carry in their environment. */
const MARKER = ["fake", "dev", "preview", "marker"].join("-");

/** The setup the Project names; the dev command needs one. */
const SETUP_SCRIPT = "#!/bin/sh\nexit 0\n";

/**
 * A dev server that never listens: it starts a child, then waits, and
 * both carry the marker.
 */
const DEV_SCRIPT = `#!/bin/sh
export MAIA_STORY_MARKER=${MARKER}
sleep 600 &
exec sleep 601
`;

/** How long the story waits for the server to start, and for it to end. */
const WAIT_MS = 30_000;
const POLL_MS = 200;

/** The processes that carry the marker. */
const serverProcesses = () =>
  strayProcesses(MARKER, "/proc", ["cmdline", "environ"]).length;

/**
 * Polls `serverProcesses` until `done` holds or `deadline` passed, and
 * resolves with the last count.
 * @param {(count: number) => boolean} done @param {number} [deadline]
 * @returns {Promise<number>}
 */
const countUntil = async (done, deadline = Date.now() + WAIT_MS) => {
  const count = serverProcesses();
  if (done(count) || Date.now() >= deadline) return count;
  await sleep(POLL_MS);
  return countUntil(done, deadline);
};

/**
 * The exit code of a `maia --json` call and the error code it printed on
 * either stream.
 * @param {Readonly<{ code: number | null; stderr: string; stdout: string }>} ran
 * @returns {Exit}
 */
const exitOf = ({ code, stderr, stdout }) => {
  const text = stdout.trim() === "" ? stderr : stdout;
  try {
    const error = at(JSON.parse(text), ["error", "code"]);
    return typeof error === "string" ? { code, error } : { code };
  } catch {
    return { code };
  }
};

/**
 * A port the Node leases to `session` for its dev server.
 * @param {Guarded} fixture @param {string} session
 */
const leaseFor = async (fixture, session) =>
  textAt(
    await cli(fixture, [
      "port",
      "lease",
      "acquire",
      "--purpose",
      "dev-server",
      "--session",
      session,
    ]),
    ["lease", "leaseId"],
  );

/**
 * `maia --json session stop` of `session` at its current revision.
 * @param {Guarded} fixture @param {string} session
 */
const stopped = async (fixture, session) =>
  runProgram(fixture, [
    "maia",
    "--json",
    "session",
    "stop",
    session,
    "--expected-revision",
    textAt(await cli(fixture, ["session", "show", session]), [
      "session",
      "revision",
    ]),
  ]);

/**
 * Starts the Session's preview and, while the start waits for the server
 * to listen, stops the Session; then counts the server's processes until
 * none runs. Resolves with what each step did, and the Session.
 * @param {Guarded} fixture @param {string} session
 */
const stoppedWhileStarting = async (fixture, session) => {
  const starting = runProgram(fixture, [
    "maia",
    "--json",
    "session",
    "browser",
    "preview",
    "start",
    session,
    "--lease-id",
    await leaseFor(fixture, session),
  ]);
  const before = await countUntil((count) => count > 0);
  const stop = exitOf(await stopped(fixture, session));
  const start = exitOf(await starting);
  const after = await countUntil((count) => count === 0);
  return { after, before, session, start, stop };
};

const TEXT = "Reply with the single word quince.";

/**
 * The preview-stop KPI: each run on its own fresh root. The clock
 * (`preview-stop`) runs from the first Session's create to the verifier's
 * pass; the verifier reads the run's record (`MAIA_BENCH_EXPECTED`).
 */
export const previewStop = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    await commitProject(ready.fixture.repository, {
      scripts: { ["dev.sh"]: DEV_SCRIPT, ["setup.sh"]: SETUP_SCRIPT },
      worktree: {
        dev: ["/bin/sh", "scripts/dev.sh"],
        schemaVersion: 1,
        setup: ["/bin/sh", "scripts/setup.sh"],
      },
    });
    const first = await refusedFirst(ready, TEXT);
    await confirmedAndResumed(ready.fixture, first, TEXT);
    const run = await stoppedWhileStarting(ready.fixture, first.session);
    const path = join(ready.fixture.root, "preview-stop-run.json");
    await writeFile(path, JSON.stringify(run), { mode: 0o600 });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "the Project names a setup script and a dev command whose server never listens; after a person confirms the setup, the story leases a port for the coding Session, starts its preview and stops the Session while the start waits. The verifier checks the server ran, the start failed with browser_preview_failed, the stop succeeded and no process of the server still runs",
  series: "preview-stop",
  story: "preview-stop",
});
