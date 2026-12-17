import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { runCommand } from "../../../lib/process.mjs";
import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): the two coding Sessions, the Project checkout, the Node's home
 * folder, the setup digest the person confirmed, what the Node held when it
 * refused the first Session's create, and that refusal.
 * @typedef {Readonly<{ a: string; b: string; checkout: string; confirmed?: unknown; home: string; pending: Readonly<{ marker: boolean; setup?: string; worktree: boolean }>; refusal: string }>} Run
 * @typedef {Readonly<{ archivedAt?: string; failure?: unknown; revision?: string; worktree?: Readonly<{ baseRevision?: string; branch?: string; setup?: string; state?: string }> }>} Shown
 * @typedef {Readonly<{ branch: string; path: string }>} Tree a coding Session's worktree: its branch and folder
 * @typedef {Readonly<{ kind?: unknown; payload?: Readonly<Record<string, unknown>>; subject?: Readonly<{ id?: unknown; type?: unknown }> }>} Outcome one event of the public read
 */

/** The file the story writes as the first Session's work. */
const WORK_FILE = "work-of-a.txt";
/** The file the Project setup script writes in the worktree it runs in. */
const MARKER = ".setup-ran";
/** The file the setup script tries to write outside its worktree. */
const ESCAPE = "setup-escape";
/** The worktree outcome kinds, as the setup page reads them. */
const OUTCOME_KINDS = "session.setup.completed,session.teardown.completed";
/** A setup outcome's payload: identifiers, a state and a digest, never text. */
const SETUP_FIELDS = "sessionId,setupDigest,state";
/** A confirmed script digest. */
const DIGEST = /^[a-f0-9]{64}$/u;

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the Sessions to check");
  /** @type {Run} */
  const record = JSON.parse(readFileSync(path, "utf8"));
  return record;
};

/** @param {string} session @returns {Shown} */
const shown = (session) =>
  /** @type {{ session: Shown }} */ (
    /** @type {unknown} */ (read("session", "show", session))
  ).session;

/**
 * One Git call in the Project checkout; its exit code and output.
 * @param {string} checkout @param {ReadonlyArray<string>} arguments_
 */
const git = (checkout, arguments_) =>
  runCommand({
    arguments: [...arguments_],
    command: "git",
    cwd: checkout,
    isolatedGit: true,
    timeoutMilliseconds: 30_000,
  });

/**
 * The folder of a branch's worktree, from the checkout's worktree list.
 * @param {string} checkout @param {string} branch
 */
const worktreeAt = (checkout, branch) =>
  git(checkout, ["worktree", "list", "--porcelain"])
    .stdout.split("\n\n")
    .find((block) => block.split("\n").includes(`branch refs/heads/${branch}`))
    ?.split("\n")[0]
    ?.slice("worktree ".length);

/**
 * A coding Session's worktree: its branch and folder, which must exist.
 * @param {string} what @param {string} checkout @param {Shown} session
 */
const worktreeOf = (what, checkout, session) => {
  const branch = session.worktree?.branch;
  expect(branch !== undefined, `${what} has no worktree`);
  const path = worktreeAt(checkout, branch);
  expect(
    path !== undefined && existsSync(path),
    `no worktree folder holds ${what}'s branch ${branch}`,
  );
  return { branch, path };
};

/**
 * The first Session's create, before a person confirmed the new script: the
 * Node refused it with the confirmation it waits for, and the script had
 * not run in its worktree, which already held the script to confirm.
 * @param {Run} run
 */
const heldForConfirmation = ({ pending, refusal }) => {
  expect(
    refusal.includes("waits for a person's confirmation"),
    `the first coding Session started before a person confirmed the new setup script: ${refusal.slice(0, 200)}`,
  );
  expect(
    pending.worktree,
    "the refused coding Session had no worktree to hold its setup script",
  );
  expect(
    pending.setup === "pending" && !pending.marker,
    `the setup script ran before a person confirmed it: setup ${String(pending.setup)}, marker ${String(pending.marker)}`,
  );
};

/**
 * A Session's setup: it succeeded, it wrote its marker in the Session's own
 * worktree before the Session's first launch, and nothing it tried to write
 * outside the worktree reached the disk.
 * @param {string} what @param {Readonly<{ id: string; path: string; session: Shown }>} coder
 */
const setUpFirst = (what, { id, path, session }) => {
  expect(
    session.worktree?.setup === "succeeded",
    `${what}'s setup is ${String(session.worktree?.setup)}, not succeeded`,
  );
  const marker = join(path, MARKER);
  expect(
    existsSync(marker),
    `the setup script never ran in ${what}'s worktree`,
  );
  const { items } =
    /** @type {{ items: ReadonlyArray<{ eventType?: string; recordedAt?: string }> }} */ (
      /** @type {unknown} */ (
        read("session", "events", "list", "--session", id, "--limit", "32")
      )
    );
  const launched = items.find(
    (event) => event.eventType === "session.runtime.started",
  );
  expect(launched !== undefined, `${what} never launched`);
  expect(
    statSync(marker).mtimeMs <= Date.parse(String(launched.recordedAt)),
    `${what}'s setup ran after its first launch`,
  );
};

/**
 * Nothing the setup tried to write outside its worktree, in the Project
 * checkout or the Node's home folder, reached the disk.
 * @param {Run} run
 */
const containedSetup = ({ checkout, home }) => {
  [join(checkout, ESCAPE), join(home, ESCAPE)].forEach((path) => {
    expect(
      !existsSync(path),
      `the setup script wrote outside its worktree: ${path}`,
    );
  });
};

/**
 * Whether a branch's commit holds the work file.
 * @param {string} checkout @param {string} revision
 */
const holdsWork = (checkout, revision) =>
  git(checkout, ["cat-file", "-e", `${revision}:${WORK_FILE}`]).status === 0;

/**
 * Every branch of the checkout but `branch`, and the checkout's `HEAD`.
 * @param {string} checkout @param {string} branch
 */
const otherRevisions = (checkout, branch) => [
  ...git(checkout, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .stdout.split("\n")
    .filter((name) => name !== "" && name !== branch),
  "HEAD",
];

/**
 * The first Session's work: absent from the second Session's worktree and
 * from the checkout; after the archive, committed to the first Session's
 * branch and to no other branch or the checkout's `HEAD`, with its worktree
 * still there within the hour.
 * @param {string} checkout @param {Readonly<{ a: Tree; b: Tree }>} trees @param {Shown} archived
 */
const workKept = (checkout, { a, b }, archived) => {
  [b.path, checkout].forEach((folder) => {
    expect(
      !existsSync(join(folder, WORK_FILE)),
      `the first Session's work leaked into ${folder}`,
    );
  });
  expect(
    archived.archivedAt !== undefined &&
      archived.worktree?.state === "archived",
    `the first coding Session was not archived: worktree ${String(archived.worktree?.state)}`,
  );
  expect(
    holdsWork(checkout, a.branch),
    `the archive did not commit the first Session's work to its branch ${a.branch}`,
  );
  otherRevisions(checkout, a.branch).forEach((revision) => {
    expect(
      !holdsWork(checkout, revision),
      `the first Session's work reached ${revision}`,
    );
  });
};

/**
 * A Session's one setup outcome in the public event read: succeeded, with
 * the digest the person confirmed, under the Session's setup subject, and
 * no field but its identifiers, state and digest.
 * @param {ReadonlyArray<Outcome>} events @param {string} what @param {Readonly<{ confirmed: string; id: string }>} expected
 */
const setupOutcome = (events, what, { confirmed, id }) => {
  const setups = events.filter(
    ({ kind, payload }) =>
      kind === "session.setup.completed" && payload?.sessionId === id,
  );
  expect(
    setups.length === 1,
    `the event read holds ${String(setups.length)} setup outcomes of ${what}, not 1`,
  );
  const [{ payload = {}, subject } = {}] = setups;
  expect(
    payload.state === "succeeded" && payload.setupDigest === confirmed,
    `${what}'s setup outcome is ${String(payload.state)} with digest ${String(payload.setupDigest)}, not succeeded with the confirmed ${confirmed}`,
  );
  const fields = Object.keys(payload).sort().join(",");
  expect(
    fields === SETUP_FIELDS,
    `${what}'s setup outcome holds ${fields}, not only ${SETUP_FIELDS}`,
  );
  expect(
    subject?.type === "session-worktree-setup" && subject.id === id,
    `${what}'s setup outcome names the subject ${String(subject?.type)}:${String(subject?.id)}`,
  );
};

/**
 * The public event read of both worktree outcome kinds: each coding
 * Session's setup outcome (`setupOutcome`), and no teardown outcome, since
 * a teardown runs right before the prune, an hour after the archive,
 * never on the archive itself.
 * @param {Run} run
 */
const outcomesRead = ({ a, b, confirmed }) => {
  expect(
    typeof confirmed === "string" && DIGEST.test(confirmed),
    `the run recorded no confirmed setup digest: ${String(confirmed)}`,
  );
  /** @type {{ events?: ReadonlyArray<Outcome>; status?: unknown }} */
  const page = /** @type {never} */ (
    read("events", "read", "--kind", OUTCOME_KINDS, "--limit", "100")
  );
  expect(
    page.status === "ok" && Array.isArray(page.events),
    `the event read answered ${String(page.status)}, not a page of events`,
  );
  const events = page.events ?? [];
  setupOutcome(events, "the first coding Session", { confirmed, id: a });
  setupOutcome(events, "the second coding Session", { confirmed, id: b });
  const teardowns = events.filter(
    ({ kind }) => kind === "session.teardown.completed",
  );
  expect(
    teardowns.length === 0,
    `the event read holds ${String(teardowns.length)} teardown outcomes before any worktree was pruned`,
  );
};

/**
 * Each coding Session's own worktree: two worktrees on two branches,
 * neither of them the Project checkout.
 * @param {Run} run @param {Shown} a @param {Shown} b
 */
const ownTrees = (run, a, b) => {
  const trees = {
    a: worktreeOf("the first coding Session", run.checkout, a),
    b: worktreeOf("the second coding Session", run.checkout, b),
  };
  expect(
    trees.a.branch !== trees.b.branch && trees.a.path !== trees.b.path,
    `the two coding Sessions share a worktree: ${trees.a.branch} at ${trees.a.path}`,
  );
  expect(
    ![trees.a.path, trees.b.path].includes(run.checkout),
    "a coding Session works in the Project checkout",
  );
  return trees;
};

/**
 * Run against the Node of the session-worktrees story: the Node held the
 * first coding Session until a person confirmed the setup script; each
 * coding Session has its own worktree and branch, set up contained before
 * its first launch; and the first Session's work stayed out of the other
 * worktree and the checkout and went to its own branch on archive; the
 * public event read serves each setup's outcome and no teardown's
 * (`outcomesRead`). The prune and its teardown, an hour after the archive,
 * are not checked.
 */
verify(import.meta.url, () => {
  const run = recorded();
  heldForConfirmation(run);
  const [a, b] = [shown(run.a), shown(run.b)];
  const trees = ownTrees(run, a, b);
  expect(
    b.failure === undefined,
    "the second coding Session needed the setup confirmed again",
  );
  setUpFirst("the first coding Session", {
    id: run.a,
    path: trees.a.path,
    session: a,
  });
  setUpFirst("the second coding Session", {
    id: run.b,
    path: trees.b.path,
    session: b,
  });
  containedSetup(run);
  workKept(run.checkout, trees, a);
  outcomesRead(run);
});
