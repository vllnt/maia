import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runProgram } from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { scrubbed } from "../providers/codex-version.mjs";
import { noSandbox } from "../security/sandbox-story.mjs";
import {
  commitProject,
  refusedFirst,
  resumedAndAnswered,
} from "../sessions/session-worktrees-story.mjs";

/**
 * The setup-confirm-scripts story (row id.confirm, the proof of #620), on a
 * default Node with the stand-in as the signed-in agent. The Project names
 * a setup, a dev and a teardown script in `.maia/worktree.json`. A person
 * confirms the first coding Session's setup through the CLI by piping its
 * preview (`maia session setup apply --dry-run`, then `--confirm-stdin`);
 * the story then changes the setup script, so the Project's confirmation
 * no longer covers it, and confirms the second Session's setup with
 * `--yes`. Before #620 both confirms exited 64 with "The piped preview is
 * invalid", as the CLI sent the preview's `dev` and `teardown` to the
 * strict `session.setup.confirm`. The verifier judges the record and reads
 * each setup's outcome from the Node.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ code: number | null; stderr: string; stdout: string }>} Printed what one command printed, each stream scrubbed
 */

const STORY = "setup-confirm-scripts";

/** The first setup script: it marks the worktree it runs in. */
const SETUP_SCRIPT = "#!/bin/sh\nprintf 'setup ran\\n' > .setup-ran\nexit 0\n";

/** The second setup script: the same mark in other words, so a new digest. */
const CHANGED_SETUP_SCRIPT =
  "#!/bin/sh\nprintf 'setup ran, second version\\n' > .setup-ran\nexit 0\n";

/** A dev and a teardown script that the story names and never runs. */
const IDLE_SCRIPT = "#!/bin/sh\nexit 0\n";

/** The longest a command the runner starts may run before the runner ends it. */
const COMMAND_MS = 60_000;

/**
 * Commits the Project: `.maia/worktree.json` naming a setup, a dev and a
 * teardown script, each under `scripts/`, with `setup` as its setup text.
 * @param {string} checkout @param {string} setup
 */
const commitScripts = (checkout, setup) =>
  commitProject(checkout, {
    scripts: {
      ["dev.sh"]: IDLE_SCRIPT,
      ["setup.sh"]: setup,
      ["teardown.sh"]: IDLE_SCRIPT,
    },
    worktree: {
      dev: ["/bin/sh", "scripts/dev.sh"],
      schemaVersion: 1,
      setup: ["/bin/sh", "scripts/setup.sh"],
      teardown: ["/bin/sh", "scripts/teardown.sh"],
    },
  });

/**
 * `maia --json <arguments>` with `input` on standard input, each stream
 * scrubbed as the record holds it, and its standard output as printed
 * (`raw`), which the piped confirm reads with the preview's proof intact.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Promise<Printed & { raw: string }>}
 */
const maia = async (fixture, arguments_, input) => {
  const { code, stderr, stdout } = await runProgram(
    fixture,
    ["maia", "--json", ...arguments_],
    { deadline: COMMAND_MS, ...(input === undefined ? {} : { input }) },
  );
  return {
    code,
    raw: stdout,
    stderr: scrubbed(stderr),
    stdout: scrubbed(stdout),
  };
};

/**
 * The resume that runs the confirmed setup and the Session's answer:
 * "answered", or the words of the refusal, which a CLI or Node before #620
 * gives while the setup still waits.
 * @param {Guarded} fixture @param {Readonly<{ revision: string; session: string }>} first @param {string} text
 */
const resumed = (fixture, first, text) =>
  resumedAndAnswered(fixture, first, text).then(
    () => "answered",
    (/** @type {unknown} */ error) =>
      scrubbed(error instanceof Error ? error.message : String(error)),
  );

/** What the record keeps of a command: its exit and scrubbed streams. @param {Printed & { raw: string }} printed @returns {Printed} */
const recordOf = ({ code, stderr, stdout }) => ({ code, stderr, stdout });

/**
 * The first coding Session: refused until a person confirms, then its
 * preview piped back to `--confirm-stdin`, then the resume.
 * @param {Ready} ready @param {string} text
 */
const pipedSession = async (ready, text) => {
  const first = await refusedFirst(ready, text);
  const setup = ["session", "setup", "apply"];
  const preview = await maia(ready.fixture, [
    ...setup,
    first.session,
    "--dry-run",
  ]);
  const confirmed = await maia(
    ready.fixture,
    [...setup, "--confirm-stdin"],
    preview.raw,
  );
  return {
    confirmed: recordOf(confirmed),
    preview: recordOf(preview),
    resumed: await resumed(ready.fixture, first, text),
    session: first.session,
  };
};

/**
 * The second coding Session, once the setup script changed: refused again,
 * its preview, then `--yes`, then the resume.
 * @param {Ready} ready @param {string} text
 */
const yesSession = async (ready, text) => {
  await commitScripts(ready.fixture.repository, CHANGED_SETUP_SCRIPT);
  const second = await refusedFirst(ready, text);
  const setup = ["session", "setup", "apply", second.session];
  const preview = await maia(ready.fixture, [...setup, "--dry-run"]);
  const confirmed = await maia(ready.fixture, [...setup, "--yes"]);
  return {
    confirmed: recordOf(confirmed),
    preview: recordOf(preview),
    resumed: await resumed(ready.fixture, second, text),
    session: second.session,
  };
};

const TEXT = "Reply with the single word medlar.";

/**
 * The setup-confirm-scripts KPI: each run on its own fresh root. The clock
 * (`setup-confirm-scripts`) runs from the first Session's create to the
 * verifier's pass; the verifier reads the run's record
 * (`MAIA_BENCH_EXPECTED`).
 */
export const setupConfirmScripts = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    await commitScripts(ready.fixture.repository, SETUP_SCRIPT);
    const a = await pipedSession(ready, TEXT);
    const b = await yesSession(ready, TEXT);
    const path = join(ready.fixture.root, `${STORY}-run.json`);
    const run = {
      a: a.session,
      b: b.session,
      confirmedA: a.confirmed,
      confirmedB: b.confirmed,
      previewA: a.preview,
      previewB: b.preview,
      resumedA: a.resumed,
      resumedB: b.resumed,
    };
    await writeFile(path, JSON.stringify(run), { mode: 0o600 });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "the Project names a setup, a dev and a teardown script; a first coding Session (--base) is refused until a person confirms its setup by piping maia session setup apply --dry-run to --confirm-stdin, then resumes; the story changes the setup script, and a second coding Session is refused again until maia session setup apply --yes confirms the new digest, then resumes. The verifier checks each preview shows all three scripts unconfirmed, each confirm exited 0 with a succeeded receipt for its own Session and digest, each Session answered, and the Node's event read and session show hold each setup succeeded under its confirmed digest. It proves the CLI confirm of #620 for row id.confirm: a bot's fork or switch proposal and connection update stay with #620's unit tests",
  series: STORY,
  story: STORY,
});
