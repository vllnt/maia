import { spawnSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";
import { gitFixtureLocalEnvironmentVariables } from "../../lib/testing/git-fixture-environment.mjs";
import {
  commitLog,
  trailerParagraph,
} from "../../quality/ci-guards/description-trailers.mjs";
import {
  defaultBase,
  requiredQuickCoverage,
} from "../../quality/gate/check-changed.mjs";
import { coveringStamp, treeState } from "../../quality/gate/gate-stamp.mjs";
import { runGenericity } from "../../quality/genericity/genericity.mjs";
import {
  carriesPrePublicHistory,
  describeForeignRoots,
  foreignRoots,
  historyRootFix,
  historyRootUnverified,
  prePublicCarry,
  readHistoryRoot,
} from "../../quality/genericity/history-root.mjs";
import {
  changeGrowth,
  describeGrowth,
  growthVerdict,
} from "../../quality/growth.mjs";
import { splitObject } from "../../quality/public-check/identity.mjs";
import {
  outgoingObjects,
  outgoingProblems,
} from "../../quality/public-check/outgoing.mjs";
import { runHook, timeStep } from "../hook/hook.mjs";

/**
 * Before a push, stops at once when a pushed commit has no signature (the
 * repository refuses them, D-135). A ref whose new commits this clone cannot
 * establish, or that number over 10,000, gets a "not checked" note
 * (GitHub enforces signatures), and the public-data step refuses it. It then stops a pushed ref whose history reaches a root
 * commit other than the one `.github/history-root` names (a clone that cannot
 * tell gets a note, since CI checks it too). Then the public-data rules of
 * outgoing.mjs and the genericity scan read every commit and annotated tag
 * the push sends (a scan without terms gives a note, since CI fails
 * closed), then the pull request draft the branch names, if any, then the
 * quick checks (`pnpm check:changed --quick`): format of the changed files,
 * the lint, documentation and growth policies, and the tooling lint and
 * typecheck when a script changed. They build no package, run no test and
 * take no host lock, so a push takes about a minute and never waits for
 * another one. CI runs these checks again with every package lint, typecheck,
 * build and test, and is the gate a change must pass to merge. A push of
 * branch deletions or of nothing skips both. A push that fast-forwards a
 * branch the remote already has checks what changed since the remote's
 * commit. A push whose trees this machine already passed the quick checks or
 * the full local gate on (a stamp from `pnpm check:changed`, with or without
 * `--quick`) skips the quick checks and checks the growth budget alone. Every
 * destination and every ref, tags included, gets the checks. Last, a note
 * names the paragraph the pull request description needs for the change's
 * acceptance trailers; it never stops a push.
 */

/** @typedef {import("../../quality/gate/gate-stamp.mjs").Stamp} Stamp */

/**
 * @typedef {Readonly<{
 *   localRef: string;
 *   localSha: string;
 *   remoteRef: string;
 *   remoteSha?: string;
 * }>} RefUpdate
 */

/**
 * Git writes one `<local ref> <local sha> <remote ref> <remote sha>` line
 * per updated ref on standard input.
 * @param {string} input
 * @returns {ReadonlyArray<RefUpdate>}
 */
export const parseRefUpdates = (input) =>
  input
    .split("\n")
    .map((line) => line.trim().split(" "))
    .flatMap(([localRef, localSha, remoteRef, remoteSha]) =>
      localRef === undefined ||
      localSha === undefined ||
      remoteRef === undefined
        ? []
        : [
            {
              localRef,
              localSha,
              remoteRef,
              ...(remoteSha === undefined ? {} : { remoteSha }),
            },
          ],
    );

const zeroSha = /^0+$/u;

/**
 * The updates that send objects. A deletion sends none; a tag can carry
 * commits no branch holds.
 * @param {ReadonlyArray<RefUpdate>} updates
 */
const commitPushes = (updates) =>
  updates.filter(({ localSha }) => !zeroSha.test(localSha));

/** @param {ReadonlyArray<RefUpdate>} updates */
export const pushesCommits = (updates) => commitPushes(updates).length > 0;

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runRepositoryGit({ arguments: arguments_, cwd: root });

/**
 * The remote commit to check from: set when the push updates one branch
 * from HEAD and fast-forwards it from a commit this clone has. A new branch,
 * a force push, a tag or a push of two or more refs checks the whole change.
 * This trusts that the remote's commit passed the gate on its own push; for
 * one pushed with `--no-verify` or from another clone, CI catches what the
 * narrowed gate skips.
 * @param {ReadonlyArray<RefUpdate>} updates @param {string} root
 * @returns {string | undefined}
 */
export const pushedSince = (updates, root) => {
  if (updates.length !== 1) return;
  const [push] = commitPushes(updates);
  if (push?.remoteSha === undefined) return;
  if (!push.remoteRef.startsWith("refs/heads/")) return;
  const { localSha, remoteSha } = push;
  if (zeroSha.test(remoteSha)) return;
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const fastForward =
    git(root, ["merge-base", "--is-ancestor", remoteSha, localSha]).status ===
    0;
  return head === localSha && fastForward ? remoteSha : undefined;
};

/**
 * @typedef {Readonly<{ sha: string; subject: string }>} UnsignedCommit
 */

/**
 * `records` are the raw `git rev-list --header` records of the new commits.
 * @typedef {Readonly<{
 *   notChecked: ReadonlyArray<string>;
 *   records: ReadonlyArray<string>;
 *   unsigned: ReadonlyArray<UnsignedCommit>;
 * }>} SignatureScan
 */

/**
 * What a scan needs besides the pushed refs: the repository, the remote Git
 * names to the hook, and the most new commits and bytes it reads from a ref.
 * @typedef {Readonly<{
 *   bufferBytes?: number;
 *   limit?: number;
 *   remote: string | undefined;
 *   root: string;
 * }>} ScanContext
 */

/** A signed commit's raw header block holds a `gpgsig` header. */
const signatureHeader = /^gpgsig(?:-sha256)? /mu;
const maximumBufferBytes = 64 * 1024 * 1024;
const defaultMaximumCommits = 10_000;
const listedCommits = 5;

/**
 * `git rev-list --header` prints each commit as its raw header block, then
 * its message indented four spaces, so a message line never reads as a header.
 * @param {string} record
 * @returns {UnsignedCommit | undefined}
 */
const unsignedCommit = (record) => {
  const split = record.indexOf("\n\n");
  const header = split === -1 ? record : record.slice(0, split);
  if (signatureHeader.test(header)) return;
  const message = split === -1 ? "" : record.slice(split + 2);
  return {
    sha: header.split("\n", 1)[0] ?? "",
    subject: (message.split("\n", 1)[0] ?? "").trim(),
  };
};

/**
 * The `rev-list` range of the commits one pushed ref adds, or the reason this
 * clone cannot establish it. GitHub judges an update's whole range,
 * `remoteSha..localSha`, so no other branch excuses a commit in it. A new
 * branch adds what the destination remote's tracking branches do not reach;
 * another remote's branches, or none of the destination's, say nothing about
 * what it has.
 * @param {RefUpdate} push @param {ScanContext} context
 * @returns {Readonly<{ range: ReadonlyArray<string> }> | Readonly<{ reason: string }>}
 */
const addedRange = ({ localSha, remoteRef, remoteSha }, { remote, root }) => {
  if (remoteSha !== undefined && !zeroSha.test(remoteSha)) {
    return git(root, ["cat-file", "-e", `${remoteSha}^{commit}`]).status === 0
      ? { range: [localSha, "--not", remoteSha] }
      : {
          reason: `${remoteRef}: this clone lacks the remote's commit ${remoteSha.slice(0, 8)}`,
        };
  }
  if (
    remote === undefined ||
    git(root, ["for-each-ref", "--count=1", `refs/remotes/${remote}`])
      .stdout === ""
  ) {
    return {
      reason: `${remoteRef}: this clone has no remote-tracking branches to tell what the new branch adds`,
    };
  }
  return { range: [localSha, "--not", `--remotes=${remote}`] };
};

/**
 * The raw records of a range, or undefined when they overflow the buffer.
 * @param {ReadonlyArray<string>} range
 * @param {Readonly<{ bufferBytes: number; limit: number; root: string }>} read
 * @returns {ReadonlyArray<string> | undefined}
 */
const rangeRecords = (range, { bufferBytes, limit, root }) => {
  try {
    const result = runRepositoryGit({
      arguments: [
        "rev-list",
        "--header",
        `--max-count=${String(limit + 1)}`,
        ...range,
      ],
      cwd: root,
      maximumBufferBytes: bufferBytes,
    });
    if (result.status !== 0) {
      throw new Error(`git rev-list failed: ${result.stderr.trim()}`);
    }
    return result.stdout.split("\0").filter((record) => record !== "");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOBUFS") {
      return;
    }
    throw error;
  }
};

/**
 * Reads at most `limit` commits of one ref's range in a single walk.
 * @param {RefUpdate} push @param {ScanContext} context
 * @returns {Readonly<{ notChecked?: string; records: ReadonlyArray<string>; unsigned: ReadonlyArray<UnsignedCommit> }>}
 */
const scanRef = (push, context) => {
  const {
    bufferBytes = maximumBufferBytes,
    limit = defaultMaximumCommits,
    root,
  } = context;
  const added = addedRange(push, context);
  if ("reason" in added) {
    return { notChecked: added.reason, records: [], unsigned: [] };
  }
  const records = rangeRecords(added.range, { bufferBytes, limit, root });
  if (records === undefined) {
    return {
      notChecked: `${push.remoteRef}: its new commits overflow the read buffer`,
      records: [],
      unsigned: [],
    };
  }
  return records.length > limit
    ? {
        notChecked: `${push.remoteRef}: more than ${String(limit)} new commits`,
        records: [],
        unsigned: [],
      }
    : {
        records,
        unsigned: records.flatMap((record) => unsignedCommit(record) ?? []),
      };
};

/**
 * The unsigned commits a push adds, and the refs whose range this clone could
 * not establish or that were too long to read. Whether a signature is valid is
 * GitHub's to say: this checks that one is present, because verifying it
 * locally needs an allowed-signers file the repository does not manage.
 * @param {ReadonlyArray<RefUpdate>} updates @param {ScanContext} context
 * @returns {SignatureScan}
 */
export const scanPush = (updates, context) => {
  const scans = commitPushes(updates).map((push) => scanRef(push, context));
  return {
    notChecked: scans.flatMap(({ notChecked }) => notChecked ?? []),
    records: [
      ...new Map(
        scans
          .flatMap(({ records }) => records)
          .map((record) => [record.split("\n", 1)[0], record]),
      ).values(),
    ],
    unsigned: [
      ...new Map(
        scans
          .flatMap(({ unsigned }) => unsigned)
          .map((commit) => [commit.sha, commit]),
      ).values(),
    ],
  };
};

/**
 * How a fix replaces commits without rewriting history, which the repository
 * forbids (no amend, no rebase): the branch's own change, as one new commit
 * on a new branch from origin/main. A branch that shares history with
 * origin/main squash-merges: that applies what the branch changed and
 * nothing else, so main's newer commits stay. A pre-public branch (see
 * `carriesPrePublicHistory`) takes the history root fix's steps instead. A
 * clone that cannot check its root gets the squash steps. The person writes
 * a new message: a squash pre-fills the old ones, which may hold the term a
 * fix removes.
 * @param {string} root @param {ReadonlyArray<string>} tips
 */
const carryToNewBranch = (root, tips) =>
  tips.some((tip) => carriesPrePublicHistory(root, tip))
    ? prePublicCarry
    : 'commit the same change again on a new branch from origin/main (git switch -c <new-branch> origin/main, then git merge --squash <this-branch>, then git commit -S -m "<message>")';

/**
 * The signature step's outcome for a push.
 * @param {ReadonlyArray<RefUpdate>} updates @param {ScanContext} context
 * @returns {Readonly<{ fix?: string; notes: ReadonlyArray<string>; problems: ReadonlyArray<string> }>}
 */
export const checkSignatures = (updates, context) => {
  const { notChecked, unsigned } = scanPush(updates, context);
  const notes = notChecked.map(
    (reason) => `not checked, GitHub still enforces signatures: ${reason}`,
  );
  if (unsigned.length === 0) return { notes, problems: [] };
  return {
    fix: `turn signing on once (git config commit.gpgsign true, git config user.signingkey <key>, and for an SSH key git config gpg.format ssh), then ${carryToNewBranch(
      context.root,
      commitPushes(updates).map(({ localSha }) => localSha),
    )}; push that branch`,
    notes,
    problems: [
      `${String(unsigned.length)} commit(s) in this push have no signature, and the repository refuses them:`,
      ...unsigned
        .slice(0, listedCommits)
        .map(({ sha, subject }) => `${sha.slice(0, 8)} ${subject}`),
      ...(unsigned.length > listedCommits
        ? [`and ${String(unsigned.length - listedCommits)} more`]
        : []),
    ],
  };
};

/**
 * The history root step: every pushed ref's whole history must grow from
 * `expected`, the public repository's root commit. A clone that cannot tell
 * (no root named, or shallow) gets a note instead of a wrong verdict.
 * @param {ReadonlyArray<RefUpdate>} updates @param {string} root
 * @param {string} expected empty when the clone names no valid root
 */
export const historyRootStep = (updates, root, expected) =>
  timeStep("History root", () => {
    const unverified = historyRootUnverified(root, expected || undefined);
    if (unverified !== undefined || expected === "") {
      return Promise.resolve({
        notes: [`not checked: ${unverified ?? ""}`],
        problems: [],
      });
    }
    const roots = [
      ...new Set(
        commitPushes(updates).flatMap(({ localSha }) =>
          foreignRoots(root, localSha, expected),
        ),
      ),
    ];
    return Promise.resolve(
      roots.length === 0
        ? { problems: [] }
        : {
            fix: historyRootFix,
            problems: describeForeignRoots(roots, expected),
          },
    );
  });

/**
 * Whether to run the gate. A read error runs it: an unknown push must not
 * pass unchecked.
 * @param {string | Error} input
 */
export const gateNeeded = (input) =>
  input instanceof Error || pushesCommits(parseRefUpdates(input));

/** Standard input, or the error that kept Git's ref list from us. */
const readStandardInput = () => {
  try {
    return readFileSync(0, "utf8");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

/**
 * Git exports repository locators such as GIT_DIR to hooks. Tools the gate
 * runs may create their own fixture repositories, so the locators must not
 * reach them; Git still finds this repository from the working directory.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const unlocatedEnvironment = (environment) =>
  Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !gitFixtureLocalEnvironmentVariables.includes(name),
    ),
  );

/**
 * @param {ReadonlyArray<RefUpdate> | undefined} updates
 * @param {string} root @param {string | undefined} remote
 */
const signatureStep = (updates, root, remote) =>
  timeStep("Commit signatures", () =>
    Promise.resolve(
      updates === undefined
        ? {
            notes: ["not checked: Git's list of pushed refs could not be read"],
            problems: [],
          }
        : checkSignatures(updates, { remote, root }),
    ),
  );

/**
 * What the hook runs through pnpm: the quick checks, never the local gate,
 * which builds and tests and waits for the host lock.
 * @param {string} [since]
 */
export const quickChecksArguments = (since) => [
  "check:changed",
  "--quick",
  ...(since === undefined ? [] : ["--since", since]),
];

/** @param {string} [since] */
export const quickChecksCommand = (since) =>
  `pnpm ${quickChecksArguments(since).join(" ")}`;

/** @param {string | undefined} since */
const quickChecksStep = (since) => {
  const command = quickChecksCommand(since);
  return timeStep(`Quick checks (${command})`, () => {
    console.info(`pre-push: running ${command}`);
    const result = spawnSync("pnpm", quickChecksArguments(since), {
      cwd: repositoryRoot,
      env: unlocatedEnvironment(process.env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (result.error) throw result.error;
    return Promise.resolve(
      result.status === 0
        ? { problems: [] }
        : {
            fix: `fix the failing check above, commit, and push again; ${command} reruns it`,
            problems: ["a check failed; its output is above"],
          },
    );
  });
};

/**
 * The stamps showing that this machine passed the quick checks on the tree of
 * every pushed commit, or undefined when a commit lacks one. The gate also
 * checks uncommitted files, which a stamp says nothing about, so a dirty
 * working tree has none. `base` is what the gate would compare against.
 * @param {ReadonlyArray<RefUpdate>} updates
 * @param {Readonly<{ base: string; environment?: Readonly<NodeJS.ProcessEnv>; node?: string; now?: number; required?: import("../../quality/gate/gate-stamp.mjs").StampCoverage | (() => import("../../quality/gate/gate-stamp.mjs").StampCoverage | undefined); root: string }>} options
 * @returns {ReadonlyArray<Stamp> | undefined}
 */
export const passedStamps = (updates, options) => {
  const pushes = commitPushes(updates);
  if (pushes.length === 0 || treeState(options.root).status !== "") return;
  const stamps = pushes.flatMap(
    ({ localSha }) => coveringStamp({ ...options, sha: localSha }) ?? [],
  );
  return stamps.length === pushes.length ? stamps : undefined;
};

/** @param {ReadonlyArray<Stamp>} stamps */
export const describeStamps = (stamps) =>
  `quick checks already passed for tree ${stamps
    .map(
      ({ at, tree }) =>
        `${tree.slice(0, 8)} at ${at.slice(0, 16).replace("T", " ")} UTC`,
    )
    .join(", ")}`;

/** @param {string} path */
const readDraft = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { problems: [`cannot read the draft: ${reason}`] };
  }
};

/**
 * The checks CI runs on a pull request's title and description
 * (`pre-critic.mjs` in its text mode), on the draft the pushed branch names:
 * `git config branch.<name>.pullRequestBodyFile <file>`, and
 * `branch.<name>.pullRequestTitle` for its title. A branch that names no
 * draft has no step, and a draft the hook cannot read refuses the push.
 * @param {string} root @param {string} base
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {Promise<import("../hook/hook.mjs").StepResult> | undefined}
 */
export const draftStep = (root, base, environment) => {
  const branch = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  /** @param {string} key */
  const setting = (key) =>
    git(root, [
      "config",
      "--get",
      `branch.${branch.stdout.trim()}.${key}`,
    ]).stdout.trim();
  const file = branch.status === 0 ? setting("pullRequestBodyFile") : "";
  if (file === "") return;
  const title = setting("pullRequestTitle");
  const fix = `edit the draft, or the setting that names it (branch.${branch.stdout.trim()}.pullRequestBodyFile), and push again`;
  return timeStep("Pull request draft", async () => {
    const description = readDraft(resolve(root, file));
    if (typeof description !== "string") return { fix, ...description };
    const { textFindings } = await import("../../quality/gate/pre-critic.mjs");
    const { findings, unverified } = textFindings({
      base,
      description,
      environment,
      root,
      ...(title === "" ? {} : { title }),
    });
    return { fix, notes: unverified, problems: findings };
  });
};

/**
 * The growth budget depends on commit messages (a `Growth-Accepted` trailer),
 * which a tree does not fix, so a push that skips the gate still checks it.
 * @param {string} root @param {string} base
 */
const growthStep = (root, base) =>
  timeStep("Growth budget", () => {
    const growth = changeGrowth(root, base);
    const lines = describeGrowth(growth).split("\n");
    return Promise.resolve(
      growthVerdict(growth) === "fail"
        ? {
            fix: "split the change, delete or reuse code, or accept it with a Growth-Accepted trailer in a commit message; push again",
            problems: lines,
          }
        : {
            notes: growthVerdict(growth) === "pass" ? [] : lines,
            problems: [],
          },
    );
  });

/**
 * The commits and annotated tags a push sends, and the refs not listed.
 * @typedef {Readonly<{
 *   notChecked: ReadonlyArray<string>;
 *   objects: ReadonlyArray<import("../../quality/public-check/outgoing.mjs").OutgoingObject>;
 * }>} Outgoing
 */

/**
 * @param {ReadonlyArray<RefUpdate>} updates @param {ScanContext} context
 * @returns {Outgoing}
 */
export const readOutgoing = (updates, context) => {
  const { notChecked, records } = scanPush(updates, context);
  return {
    notChecked,
    objects: outgoingObjects(context.root, {
      records,
      tips: commitPushes(updates).map(({ localSha }) => localSha),
    }),
  };
};

/**
 * The public-data step: the rules of outgoing.mjs on every commit and
 * annotated tag the push sends. It fails closed: it refuses a ref whose
 * new commits this clone cannot list, since no later check reads a planning
 * path that a later commit removes.
 * @param {Outgoing | undefined} outgoing @param {string} root
 */
export const publicDataStep = (outgoing, root) =>
  timeStep("Public data", () => {
    const unlisted = (
      outgoing?.notChecked ?? ["Git's list of pushed refs could not be read"]
    ).map((reason) => `not listed, so refused: ${reason}`);
    const findings = outgoingProblems(root, outgoing?.objects ?? []);
    const fix = [
      unlisted.length > 0 &&
        "when the remote's commit is missing or nothing tracks it, run git fetch <remote>; over 10,000 commits or 64 MiB, push an earlier commit first (git push <remote> <commit>:refs/heads/<branch>), then the rest",
      findings.length > 0 &&
        `remove what each finding names (the log never prints it): an address or user-home path in a message, a planning file in any commit; for an identity, set git config user.email to your GitHub noreply address (<id>+<login>@users.noreply.github.com); then ${carryToNewBranch(root, ["HEAD"])}`,
      "push again",
    ]
      .filter(Boolean)
      .join("; ");
    const problems = [...unlisted, ...findings];
    return Promise.resolve(
      problems.length === 0 ? { problems } : { fix, problems },
    );
  });

/**
 * What the genericity scan reads of a push: its commits, or the commits
 * since `base` when this clone could not list them all, and each annotated
 * tag's header and message apart, so a line counts within its message.
 * @param {string} base @param {Outgoing | undefined} outgoing
 */
const genericityTargets = (base, outgoing) => {
  const objects = outgoing?.objects ?? [];
  return {
    commits:
      outgoing === undefined || outgoing.notChecked.length > 0
        ? `${base}..HEAD`
        : objects.filter(({ kind }) => kind === "commit").map(({ sha }) => sha),
    texts: objects
      .filter(({ kind }) => kind === "tag")
      .flatMap(({ label, text }) => {
        const { headers, message } = splitObject(text);
        return [
          { label: `${label} header`, text: headers },
          { label: `${label} message`, text: message },
        ];
      }),
  };
};

/**
 * The genericity scan of the tracked files and what a push sends.
 * @param {string} root @param {string} base
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; outgoing?: Outgoing | undefined }>} scan
 */
export const genericityStep = (root, base, { environment, outgoing }) =>
  timeStep("Genericity", () => {
    const { lines, status } = runGenericity(genericityTargets(base, outgoing), {
      environment,
      root,
    });
    // Git needs full commit ids; a finding names the short one.
    const shown = lines.map((line) =>
      line.replaceAll(/\b(commit [\da-f]{8})[\da-f]{32,56}\b/gu, "$1"),
    );
    return Promise.resolve(
      status === "failed"
        ? {
            fix: `remove the private data at each place named above (a term, or the user-home path or private address the finding names; use $HOME, /home/<user> or a documentation range such as 192.0.2.1): in a file, edit it and add a commit; in a commit message, write a <message> without it and ${carryToNewBranch(root, ["HEAD"])}; the log never prints what matched, so look a term up in your denylist; push again`,
            problems: shown,
          }
        : { notes: status === "unverified" ? shown : [], problems: [] },
    );
  });

/**
 * The line that keeps a change set's local loop time in its squash commit
 * (DX-3.1): the fast gate's seconds from the stamp of the pushed tree, which
 * `dx.mjs collect --loop-times` reads at a phase exit. None without them.
 * @param {Stamp | undefined} stamp
 */
const loopTimeNotes = (stamp) =>
  stamp?.seconds === undefined
    ? []
    : [
        `add this line to the last paragraph of the pull request description, so the squash commit records this change set's local loop time: Loop-Time: ${stamp.seconds} s`,
      ];

/**
 * A note with the last paragraph the pull request description needs when the
 * commits since `base` carry an acceptance trailer, read with the parser the
 * CI check uses, and the change set's Loop-Time line when `pnpm
 * check:changed` timed the pushed tree. It never fails a push: CI is that
 * check.
 * @param {string} root @param {string} base @param {Stamp | undefined} [stamp]
 */
export const trailersStep = (
  root,
  base,
  stamp = coveringStamp({ base, root, sha: "HEAD" }),
) =>
  timeStep("Description trailers", () => {
    /** @type {string} */
    let paragraph;
    try {
      paragraph = trailerParagraph(commitLog(root, base));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return Promise.resolve({
        notes: [`not checked: ${reason.trim()}`, ...loopTimeNotes(stamp)],
        problems: [],
      });
    }
    return Promise.resolve({
      notes: [
        ...(paragraph === ""
          ? []
          : [
              `end the pull request description with this paragraph (node scripts/quality/ci-guards/description-trailers.mjs --print --base ${base} prints it):`,
              ...paragraph.split("\n"),
            ]),
        ...loopTimeNotes(stamp),
      ],
      problems: [],
    });
  });

/**
 * @typedef {Readonly<{
 *   base: string;
 *   draft?: (base: string) => Promise<import("../hook/hook.mjs").StepResult> | undefined;
 *   gate: (since: string | undefined) => Promise<import("../hook/hook.mjs").StepResult>;
 *   genericity?: (base: string, outgoing?: Outgoing) => Promise<import("../hook/hook.mjs").StepResult>;
 *   historyRoot?: string;
 *   input: string | Error;
 *   publicData?: (outgoing: Outgoing | undefined) => Promise<import("../hook/hook.mjs").StepResult>;
 *   remote: string | undefined;
 *   root: string;
 *   trailers?: (base: string) => Promise<import("../hook/hook.mjs").StepResult>;
 * }>} PushContext
 */

/** @param {ReadonlyArray<RefUpdate> | undefined} updates @param {Readonly<{ base: string; root: string; since?: string }>} push */
const headRequired = (updates, { base, root, since }) => {
  if (updates?.length !== 1) return;
  const [push] = commitPushes(updates);
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  if (push?.localSha !== head) return;
  return () =>
    requiredQuickCoverage({
      base,
      root,
      ...(since === undefined ? {} : { since }),
    });
};

/**
 * The outcome once no step refused: a tree this machine already passed the
 * gate on skips it, unless a ref or a commit range of the push went unchecked
 * (a note on the first step, the signatures).
 * @param {PushContext} context
 * @param {ReadonlyArray<RefUpdate> | undefined} updates
 * @param {ReadonlyArray<import("../hook/hook.mjs").StepResult>} steps
 * @returns {Promise<import("../hook/hook.mjs").HookOutcome>}
 */
const gatedOutcome = async ({ base, gate, root }, updates, steps) => {
  const since = updates === undefined ? undefined : pushedSince(updates, root);
  const required = headRequired(updates, {
    base,
    root,
    ...(since === undefined ? {} : { since }),
  });
  const stamps =
    updates === undefined ||
    required === undefined ||
    (steps[0]?.notes ?? []).length > 0
      ? undefined
      : passedStamps(updates, { base: since ?? base, required, root });
  if (stamps !== undefined) {
    return {
      steps: [...steps, await growthStep(root, base)],
      summary: `signatures passed; ${describeStamps(stamps)}`,
    };
  }
  return {
    steps: [...steps, await gate(since)],
    summary:
      since === undefined
        ? "signatures and quick checks passed"
        : `signatures and quick checks passed for the changes since ${since.slice(0, 8)} (${quickChecksCommand(since)})`,
  };
};

/**
 * The outcome with the trailer note after the gate, when the context names
 * the step.
 * @param {PushContext} context
 * @param {import("../hook/hook.mjs").HookOutcome} outcome
 * @returns {Promise<import("../hook/hook.mjs").HookOutcome>}
 */
const withTrailers = async ({ base, trailers }, outcome) =>
  trailers === undefined
    ? outcome
    : { ...outcome, steps: [...outcome.steps, await trailers(base)] };

/** @param {ReadonlyArray<import("../hook/hook.mjs").StepResult>} steps */
const refused = (steps) => steps.some(({ problems }) => problems.length > 0);

/**
 * The public-data and genericity steps on what the push sends, each when the
 * context names it, and the summary of the one that refused.
 * @param {PushContext} context
 * @param {ReadonlyArray<RefUpdate> | undefined} updates
 * @returns {Promise<Readonly<{ steps: ReadonlyArray<import("../hook/hook.mjs").StepResult>; summary?: string }>>}
 */
const contentSteps = async (
  { base, genericity, publicData, remote, root },
  updates,
) => {
  const outgoing =
    updates === undefined ? undefined : readOutgoing(updates, { remote, root });
  const data = publicData === undefined ? [] : [await publicData(outgoing)];
  if (refused(data)) {
    return { steps: data, summary: "private data in what the push sends" };
  }
  const scans =
    genericity === undefined ? [] : [await genericity(base, outgoing)];
  return refused(scans)
    ? { steps: [...data, ...scans], summary: "deployment-specific identifiers" }
    : { steps: [...data, ...scans] };
};

/**
 * The hook's decisions apart from its inputs: signatures first, then the
 * history root when the context names it (an empty string when the clone
 * names no valid root: the step notes that), then the public-data rules and
 * the genericity scan when the context names them, both on what the push
 * sends; a refusal returns before the (slow) gate runs.
 * `base` is the change's base ref. A push of branch deletions alone needs
 * nothing: the hook trusts neither a remote's name or URL nor a
 * remote-tracking ref to say CI judged the commits.
 * @param {PushContext} context
 * @returns {Promise<import("../hook/hook.mjs").HookOutcome>}
 */
export const prePushOutcome = async (context) => {
  const { base, historyRoot, input, remote, root } = context;
  if (!gateNeeded(input)) {
    return { steps: [], summary: "nothing to check (deletions only)" };
  }
  const updates = input instanceof Error ? undefined : parseRefUpdates(input);
  const signatures = await signatureStep(updates, root, remote);
  if (signatures.problems.length > 0) {
    return { steps: [signatures], summary: "unsigned commits" };
  }
  const roots =
    updates === undefined || historyRoot === undefined
      ? []
      : [await historyRootStep(updates, root, historyRoot)];
  if (refused(roots)) {
    return { steps: [signatures, ...roots], summary: "foreign history" };
  }
  const content = await contentSteps(context, updates);
  const checked = [signatures, ...roots, ...content.steps];
  if (content.summary !== undefined) {
    return { steps: checked, summary: content.summary };
  }
  const draft = await context.draft?.(base);
  const steps = draft === undefined ? checked : [...checked, draft];
  if (draft !== undefined && refused([draft])) {
    return { steps, summary: "the pull request draft fails a check CI runs" };
  }
  return withTrailers(context, await gatedOutcome(context, updates, steps));
};

/** Git passes the remote's name (or URL) first. @type {import("../run.mjs").HookRunner} */
export const runPrePush = ([remote]) =>
  runHook("pre-push", () =>
    prePushOutcome({
      base: defaultBase(repositoryRoot),
      draft: (base) => draftStep(repositoryRoot, base, process.env),
      gate: quickChecksStep,
      genericity: (base, outgoing) =>
        genericityStep(repositoryRoot, base, {
          environment: process.env,
          outgoing,
        }),
      historyRoot: readHistoryRoot(repositoryRoot) ?? "",
      input: readStandardInput(),
      publicData: (outgoing) => publicDataStep(outgoing, repositoryRoot),
      remote,
      root: repositoryRoot,
      trailers: (base) => trailersStep(repositoryRoot, base),
    }),
  );
