import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { runIsolatedGit } from "../../lib/process.mjs";
import {
  answerOf,
  cli,
  createSession,
  recordTime,
  sendTurn,
} from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { at, storyStep } from "../onboarding/drive.mjs";
import { answered, noSandbox } from "../security/sandbox-story.mjs";

/**
 * The session-worktrees story (sess.worktree), on a default Node with the
 * stand-in as the signed-in agent. The Project names a setup script in
 * `.maia/worktree.json`. The Node refuses a first coding Session
 * (`--base`) until a person confirms the script, and it resumes once
 * confirmed; a second
 * starts without asking again. The stand-in writes no file, so the story
 * writes the first Session's work into its worktree on the host, then
 * archives that Session. The verifier checks each worktree, the setup, the
 * work and the archive on disk, and reads each setup's outcome through the
 * public event read.
 *
 * A default Node removes an archived worktree an hour after the archive,
 * longer than a canary job runs, so the story does not show the prune.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/** The file the story writes as the first Session's work. */
export const WORK_FILE = "work-of-a.txt";

/**
 * The Project setup script: it marks the worktree it runs in, then tries to
 * write the Project checkout (its first argument) and the Node's home folder
 * (its second), which its sandbox keeps off the disk. The Node gives the
 * script its own scratch `HOME`, so the real home comes as an argument.
 */
const SETUP_SCRIPT = `#!/bin/sh
printf 'setup ran\\n' > .setup-ran
printf x > "$1/setup-escape" 2>/dev/null
printf x > "$2/setup-escape" 2>/dev/null
exit 0
`;

/**
 * Commits the Project's `.maia/worktree.json` and each script under
 * `scripts/` to the checkout, so each new worktree holds them.
 * @param {string} checkout @param {Readonly<{ scripts: Readonly<Record<string, string>>; worktree: unknown }>} project
 */
export const commitProject = async (checkout, { scripts, worktree }) => {
  await mkdir(join(checkout, "scripts"), { recursive: true });
  await mkdir(join(checkout, ".maia"), { recursive: true });
  const files = {
    ...Object.fromEntries(
      Object.entries(scripts).map(([name, text]) => [`scripts/${name}`, text]),
    ),
    [".maia/worktree.json"]: JSON.stringify(worktree),
  };
  await Promise.all(
    Object.entries(files).map(([path, text]) =>
      writeFile(join(checkout, path), text),
    ),
  );
  const git = (/** @type {string[]} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: checkout });
  git(["add", ...Object.keys(files)]);
  git([
    "-c",
    "user.email=fake-story@example.com",
    "-c",
    "user.name=fake-story",
    "commit",
    "--quiet",
    "-m",
    "Project setup",
  ]);
};

/**
 * Commits the setup script and the Project's `.maia/worktree.json` to the
 * checkout (`commitProject`).
 * @param {string} checkout @param {string} home the Node's home folder
 */
const commitSetup = (checkout, home) =>
  commitProject(checkout, {
    scripts: { ["setup.sh"]: SETUP_SCRIPT },
    worktree: {
      schemaVersion: 1,
      setup: ["/bin/sh", "scripts/setup.sh", checkout, home],
    },
  });

/**
 * The folder of a branch's worktree, from the checkout's worktree list.
 * @param {string} checkout @param {string} branch
 */
export const worktreeOf = (checkout, branch) =>
  runIsolatedGit({
    arguments: ["worktree", "list", "--porcelain"],
    cwd: checkout,
  })
    .split("\n\n")
    .find((block) => block.split("\n").includes(`branch refs/heads/${branch}`))
    ?.split("\n")[0]
    ?.slice("worktree ".length);

/** @param {Guarded} fixture @param {string} session */
const shown = async (fixture, session) =>
  at(await cli(fixture, ["session", "show", session]), ["session"]);

/** The IDs of the Node's Sessions. @param {Guarded} fixture */
const sessionIds = async (fixture) =>
  /** @type {Array<{ id: string }>} */ (
    at(await cli(fixture, ["session", "list", "--all"]), ["items"]) ?? []
  ).map(({ id }) => id);

/**
 * The first Session's create, which the Node refuses while the new script
 * waits for a person: the refusal, the Session it left, and what the Node
 * held then (the setup's state, whether the worktree existed, and whether
 * the script marked it).
 * @param {Ready} ready @param {string} text
 */
export const refusedFirst = async (ready, text) => {
  const { fixture } = ready;
  const known = new Set(await sessionIds(fixture));
  const refusal = await createSession(ready, text).then(
    () => "accepted",
    String,
  );
  const after = await sessionIds(fixture);
  const session = after.find((id) => !known.has(id));
  if (session === undefined)
    throw new Error("the refused coding Session left no Session to resume");
  const held = await shown(fixture, session);
  const path = worktreeOf(
    fixture.repository,
    String(at(held, ["worktree", "branch"])),
  );
  const pending = {
    marker: path !== undefined && existsSync(join(path, ".setup-ran")),
    setup: at(held, ["worktree", "setup"]),
    worktree: path !== undefined && existsSync(path),
  };
  return {
    pending,
    refusal,
    revision: String(at(held, ["revision"])),
    session,
  };
};

/**
 * The preview of the Session's setup, as `maia session setup apply
 * --dry-run` prints it.
 * @param {Guarded} fixture @param {string} session
 */
export const setupPreview = (fixture, session) =>
  cli(fixture, ["session", "setup", "apply", session, "--dry-run"]);

/**
 * The resume that runs the confirmed script, and the Session's answer to a
 * new turn.
 * @param {Guarded} fixture @param {Readonly<{ revision: string; session: string }>} first @param {string} text
 */
export const resumedAndAnswered = async (
  fixture,
  { revision, session },
  text,
) => {
  await cli(fixture, [
    "session",
    "resume",
    session,
    "--expected-revision",
    revision,
  ]);
  const turn = await sendTurn(fixture, session, { text });
  await storyStep(
    "the first coding Session's answer",
    recordTime(fixture, session, answerOf(turn)),
  );
};

/**
 * The person's confirmation of the previewed script through the CLI, then
 * the resume and the answer (`resumedAndAnswered`); resolves with the
 * digest the person confirmed.
 * @param {Guarded} fixture @param {Readonly<{ revision: string; session: string }>} first @param {string} text
 */
const confirmedAndResumed = async (fixture, first, text) => {
  const preview = await setupPreview(fixture, first.session);
  await cli(
    fixture,
    ["session", "setup", "apply", "--confirm-stdin"],
    JSON.stringify(preview),
  );
  await resumedAndAnswered(fixture, first, text);
  return at(preview, ["setupDigest"]);
};

/**
 * The first Session's work, written on the host as the stand-in writes no
 * file, then its archive.
 * @param {Guarded} fixture @param {string} session
 */
const archivedWithWork = async (fixture, session) => {
  const held = await shown(fixture, session);
  const path = worktreeOf(
    fixture.repository,
    String(at(held, ["worktree", "branch"])),
  );
  if (path === undefined)
    throw new Error(`no worktree holds the branch of ${session}`);
  await writeFile(join(path, WORK_FILE), "fake-work-letters\n");
  await cli(fixture, [
    "session",
    "archive",
    session,
    "--expected-revision",
    String(at(held, ["revision"])),
  ]);
};

const TEXT = "Reply with the single word kumquat.";

/**
 * The session-worktrees KPI: each run on its own fresh root. The clock
 * (`session-worktrees`) runs from the first Session's create to the
 * verifier's pass; the verifier reads the run's record
 * (`MAIA_BENCH_EXPECTED`).
 */
export const sessionWorktrees = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    const home = ready.fixture.environment.HOME;
    if (home === undefined) throw new Error("the Node runs with no HOME");
    await commitSetup(ready.fixture.repository, home);
    const first = await refusedFirst(ready, TEXT);
    const confirmed = await confirmedAndResumed(ready.fixture, first, TEXT);
    const second = await answered(ready, ready.placement, "second coding");
    await archivedWithWork(ready.fixture, first.session);
    const path = join(ready.fixture.root, "session-worktrees-run.json");
    await writeFile(
      path,
      JSON.stringify({
        a: first.session,
        b: second,
        checkout: ready.fixture.repository,
        confirmed,
        home,
        pending: first.pending,
        refusal: first.refusal,
      }),
      { mode: 0o600 },
    );
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "the Project names a setup script; a first coding Session (--base) is refused until a person confirms it, then resumes; a second starts without a new confirmation. The story writes the first Session's work into its worktree on the host (the stand-in writes no file) and archives it. The verifier checks each Session has its own worktree and branch, the setup ran contained in each before its first launch, the work stays out of the other worktree and the checkout, and the archive committed it to the first Session's branch alone; the public event read serves each setup's outcome with the confirmed digest and no teardown outcome before the prune. The prune and its teardown, an hour after the archive, are not shown here",
  series: "session-worktrees",
  story: "session-worktrees",
});
