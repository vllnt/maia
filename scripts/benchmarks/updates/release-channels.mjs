import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { RELEASE_PACKAGES } from "../../release/npm-packages.mjs";
import {
  answerOf,
  cli,
  createSession,
  execShim,
  forget,
  recordTime,
  resultOf,
  sendTurn,
  startDocumented,
} from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import { at, stopNode, storyStep } from "../onboarding/drive.mjs";

/**
 * The release-channels story (upd.channels), on a default Node with the
 * stand-in as the signed-in agent. Before the Node first starts, the
 * published `maia-node` reads every public package's dist-tags, installs
 * the canary and the release before it (`maia-node release install`), and
 * selects the older one (`release use`); `maia` and `maia-node` then run
 * the Maia home's launchers, as on a person's PATH. The runner sets the
 * Node up on the older release and a Session answers. The story then stops the Node,
 * updates to `canary` (`release update`, previewed, then confirmed with the
 * confirmation the preview printed), starts it, and the same Session
 * answers a new turn; then again with `release use previous`. After
 * each switch it reads the restore point the switch left, and at each
 * stage what `maia node update check` reports. It records what the CLI
 * answered at each step for the verifier.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 * @typedef {import("../harness/measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ backups: ReadonlyArray<string>; ended: boolean; release?: string; state?: string; to?: string; version?: string }>} Mark the restore point a switch left (`.restore-point`): the release it left, its target, the schema version of the data, the first 16 hex digits of the SHA-256 of the state directory it names, the migration backups it lists, and whether it ends with `end`
 * @typedef {Readonly<{ kept: unknown; removed: unknown }>} Pruned what a switch's clean-up removed and why each other install stays
 * @typedef {Readonly<{ applied: unknown; confirmation: boolean; selected: unknown; state: unknown }>} Preview a `release update` preview: whether it applied, whether it printed an `<id>:<digest>` confirmation, its state, and the version `release status` then selects
 * @typedef {Readonly<{ applied: unknown; asked: string; mark: Mark; preview?: Preview; pruned: Pruned; restore: boolean; restored: boolean; selected: unknown; state?: unknown; verdict: unknown }>} Use one switch (`release use`, or `release update` with its preview), what its plan read of the data, whether it planned and ran a restore, its clean-up, the restore point it left and the selection `release status` then reads
 * @typedef {Readonly<{ canary?: string; latest?: string }>} Tags
 * @typedef {Readonly<{ asked: string; version: unknown }>} Install
 * @typedef {Readonly<{ installs: ReadonlyArray<Install>; older: string; tags: Readonly<Record<string, Tags>>; uses: ReadonlyArray<Use> }>} Prepared what `prepare` did before the Node first started
 */

/** Each stage's word, one per release the Session answers on. */
const WORDS = ["apricot", "basil", "cedar"];
const PROFILE = "default";
const RECORD = "release-channels-run.json";

/** @param {string} word */
const prompt = (word) => `Reply with ${word}.`;

/** The host's `pnpm`, which a person who installed Maia with pnpm has. */
export const hostPnpm = () =>
  execFileSync("sh", ["-c", "command -v pnpm"], { encoding: "utf8" }).trim();

/**
 * A program's exit code and output, in the fixture's repository and
 * environment. @param {Guarded} fixture @param {string} program @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<{ code: number; stderr: string; stdout: string }>}
 */
export const called = (fixture, program, arguments_) =>
  new Promise((resolve, reject) => {
    execFile(
      program,
      arguments_,
      {
        cwd: fixture.repository,
        env: fixture.environment,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 600_000,
      },
      (error, stdout, stderr) => {
        const code = error?.code ?? 0;
        if (typeof code === "number") resolve({ code, stderr, stdout });
        else reject(error ?? new Error(code));
      },
    );
  });

/**
 * `maia-node <arguments> --json`, as the fixture's PATH finds it, in the
 * fixture's environment or `environment`.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {NodeJS.ProcessEnv} [environment]
 */
export const maiaNode = async (fixture, arguments_, environment) => {
  const { code, stderr, stdout } = await called(
    environment === undefined ? fixture : { ...fixture, environment },
    join(fixture.bin, "maia-node"),
    [...arguments_, "--json"],
  );
  return storyStep(
    `maia-node ${arguments_.join(" ")}`,
    Promise.resolve().then(() =>
      resultOf("maia-node", code, stdout.trim() === "" ? stderr : stdout),
    ),
  );
};

/** One package's dist-tags. @param {Guarded} fixture @param {string} id @returns {Promise<[string, Tags]>} */
const tagsOf = async (fixture, id) => {
  const { code, stdout } = await called(fixture, join(fixture.bin, "pnpm"), [
    "view",
    id,
    "dist-tags",
    "--json",
  ]);
  if (code !== 0)
    throw new Error(`pnpm view ${id} dist-tags exited ${String(code)}`);
  /** @type {Readonly<Record<string, string>>} */
  const tags = JSON.parse(stdout);
  return [id, { canary: tags.canary, latest: tags.latest }];
};

/** A canary version, as the protocol shapes one. */
const CANARY = /^\d+\.\d+\.\d+-canary\.[1-9]\d*$/u;

/**
 * The canary published before `version`, past any nightly between them,
 * from what `pnpm view <package> versions --json` printed: a list, or a
 * single string for a package with one version.
 * @param {unknown} listed @param {string} version @returns {string | undefined}
 */
export const canaryBefore = (listed, version) => {
  /** @type {ReadonlyArray<unknown>} */
  const published = typeof listed === "string" ? [listed] : [listed].flat();
  const canaries = published.filter(
    /** @returns {each is string} */ (each) =>
      typeof each === "string" && CANARY.test(each),
  );
  const index = canaries.indexOf(version);
  return index > 0 ? canaries[index - 1] : undefined;
};

/**
 * The canary published before `version` on the registry.
 * @param {Guarded} fixture @param {string} version
 */
export const releaseBefore = async (fixture, version) => {
  const { code, stdout } = await called(fixture, join(fixture.bin, "pnpm"), [
    "view",
    "@maiaos/node",
    "versions",
    "--json",
  ]);
  if (code !== 0)
    throw new Error(`pnpm view @maiaos/node versions exited ${String(code)}`);
  const older = canaryBefore(JSON.parse(stdout), version);
  if (older === undefined)
    throw new Error(
      `the registry lists no @maiaos/node canary before ${version}`,
    );
  return older;
};

/** An `<id>:<digest>` confirmation, as a `release update` preview prints one. */
const CONFIRMATION = /^[\da-f]{32}:[\da-f]{64}$/u;

/** The first 16 hex digits of a text's SHA-256. @param {string} text */
const digestOf = (text) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * The restore point the last switch left in the Maia home. The record
 * keeps the state directory it names as a digest, so it holds no path.
 * @param {Guarded} fixture @returns {Promise<Mark>}
 */
const markOf = async (fixture) => {
  const home = String(fixture.environment.MAIA_HOME);
  const text = await readFile(join(home, ".restore-point"), "utf8");
  const lines = text.split("\n").filter((line) => line !== "");
  /** @param {string} key */
  const value = (key) =>
    lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
  const [release, schema, state, to] = [
    "release",
    "version",
    "state",
    "to",
  ].map(value);
  return {
    backups: lines.filter((line) => !line.includes("=") && line !== "end"),
    ended: lines.at(-1) === "end",
    ...(release === undefined ? {} : { release }),
    ...(state === undefined ? {} : { state: digestOf(state) }),
    ...(to === undefined ? {} : { to }),
    ...(schema === undefined ? {} : { version: schema }),
  };
};

/**
 * What a switch answered and left: its plan's read of the data, its
 * restore, its clean-up, the restore point and the selection that
 * `release status` reads after it.
 * @param {Guarded} fixture @param {unknown} reply @param {string} asked @returns {Promise<Use>}
 */
const afterSwitch = async (fixture, reply, asked) => {
  const status = await maiaNode(fixture, ["release", "status"]);
  return {
    applied: at(reply, ["applied"]),
    asked,
    mark: await markOf(fixture),
    pruned: {
      kept: at(reply, ["pruned", "kept"]),
      removed: at(reply, ["pruned", "removed"]),
    },
    restore: at(reply, ["plan", "restore"]) !== undefined,
    restored: at(reply, ["restored"]) !== undefined,
    selected: at(status, ["selected"]),
    verdict: at(reply, ["plan", "state", "verdict"]),
  };
};

/**
 * `release use <target>` on the stopped profile, and what it left.
 * @param {Guarded} fixture @param {string} target @returns {Promise<Use>}
 */
const switched = async (fixture, target) =>
  afterSwitch(
    fixture,
    await maiaNode(fixture, [
      "release",
      "use",
      target,
      "--profile",
      PROFILE,
      "--yes",
    ]),
    target,
  );

/**
 * `release update canary` on the stopped profile: its preview, the
 * selection then, and the update confirmed with the confirmation the
 * preview printed, with what it left. @param {Guarded} fixture @returns {Promise<Use>}
 */
const updated = async (fixture) => {
  const update = ["release", "update", "canary", "--profile", PROFILE];
  const preview = await maiaNode(fixture, update);
  const then = await maiaNode(fixture, ["release", "status"]);
  const confirmation = at(preview, ["confirmation"]);
  const reply = await maiaNode(fixture, [
    ...update,
    "--confirm-digest",
    String(confirmation),
  ]);
  return {
    ...(await afterSwitch(fixture, reply, "canary")),
    preview: {
      applied: at(preview, ["applied"]),
      confirmation:
        typeof confirmation === "string" && CONFIRMATION.test(confirmation),
      selected: at(then, ["selected", "version"]),
      state: at(preview, ["state"]),
    },
    state: at(reply, ["state"]),
  };
};

/** @param {Guarded} fixture */
const recordOf = (fixture) => join(fixture.root, RECORD);

/**
 * `release install <asked>` and the release it installed.
 * @param {Guarded} fixture @param {string} asked @returns {Promise<Install>}
 */
const installed = async (fixture, asked) => ({
  asked,
  version: at(await maiaNode(fixture, ["release", "install", asked]), [
    "version",
  ]),
});

/**
 * `maia` and `maia-node` lead to the Maia home's launchers, which run the
 * selected release. @param {Guarded} fixture @param {string} home
 */
const onLaunchers = (fixture, home) =>
  Promise.all(
    ["maia", "maia-node"].map((name) =>
      writeFile(join(fixture.bin, name), execShim(join(home, "bin", name)), {
        mode: 0o700,
      }),
    ),
  );

/**
 * Before the Node first starts: the dist-tags, the canary and then the
 * release before it installed and the older one selected, with `maia` and
 * `maia-node` leading to the Maia home's launchers. @param {Guarded} fixture
 */
export const prepare = async (fixture) => {
  const home = fixture.environment.MAIA_HOME;
  if (fixture.environment.MAIA_BENCH_CLI === undefined || home === undefined)
    throw new Error(
      "the release-channels story installs published releases: run it with --from",
    );
  await writeFile(join(fixture.bin, "pnpm"), execShim(hostPnpm()), {
    mode: 0o700,
  });
  const tags = Object.fromEntries(
    await Promise.all(RELEASE_PACKAGES.map(({ id }) => tagsOf(fixture, id))),
  );
  // The canary installs right after the tags, which leaves about a second
  // for a release published meanwhile to set the two apart; the older
  // release takes longer to find.
  const canary = await installed(fixture, "canary");
  const older = await releaseBefore(fixture, String(canary.version));
  const installs = [await installed(fixture, older), canary];
  const first = await switched(fixture, older);
  await onLaunchers(fixture, home);
  /** @type {Prepared} */
  const prepared = { installs, older, tags, uses: [first] };
  await writeFile(recordOf(fixture), JSON.stringify(prepared), { mode: 0o600 });
};

/** The Node that answers: its build and process. @param {Guarded} fixture */
const nodeOf = async (fixture) => {
  const status = await cli(fixture, ["status"]);
  return { commit: at(status, ["commit"]), pid: at(status, ["pid"]) };
};

/**
 * One release's stage: the CLI and the Node before a turn, the turn
 * answered, the Node after it and the Session's history then.
 * @param {Guarded} fixture @param {Use} use @param {() => Promise<{ session: string; turn: string }>} send
 */
const stage = async (fixture, use, send) => {
  const version = await cli(fixture, ["version"]);
  const node = await nodeOf(fixture);
  const { session, turn } = await send();
  await storyStep(
    `the Session's answer on ${String(at(version, ["version"]))}`,
    recordTime(fixture, session, answerOf(turn)),
  );
  const after = await nodeOf(fixture);
  const check = await cli(fixture, ["node", "update", "check"]);
  const history = await cli(fixture, ["session", "history", "read", session]);
  const messages =
    /** @type {ReadonlyArray<{ role: string; text: string }>} */ (
      at(history, ["messages"]) ?? []
    ).map(({ role, text }) => ({ role, text }));
  return {
    after,
    check: {
      available: at(check, ["available"]),
      current: at(check, ["current"]),
    },
    cli: { commit: at(version, ["commit"]), version: at(version, ["version"]) },
    history: messages,
    node,
    session,
    turn,
    use,
  };
};

/**
 * Stops `node` by its PID, selects `target` (`canary` through `release
 * update`, `previous` through `release use`) and starts the Node again.
 * @param {Guarded} fixture @param {RunningNode} node @param {string} target
 */
const restartedOn = async (fixture, node, target) => {
  await stopNode(node.pid);
  forget(fixture, node.pid);
  const use =
    target === "canary"
      ? await updated(fixture)
      : await switched(fixture, target);
  return { next: await startDocumented(fixture), use };
};

/**
 * The release-channels KPI: each run on its own fresh root. The clock
 * (`release-channels`) runs from the first Session's create to the
 * verifier's pass; the verifier reads the run's record
 * (`MAIA_BENCH_EXPECTED`).
 */
export const releaseChannels = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    const { fixture, node } = ready;
    const path = recordOf(fixture);
    /** @type {Prepared} */
    const { uses, ...run } = JSON.parse(await readFile(path, "utf8"));
    const first = await stage(fixture, /** @type {Use} */ (uses[0]), () =>
      createSession({ ...ready, placement: [] }, prompt(WORDS[0] ?? "")),
    );
    const { session } = first;
    const { stages } = await ["canary", "previous"].reduce(
      async (previous, target, index) => {
        const { node: running, stages: earlier } = await previous;
        const { next, use } = await restartedOn(fixture, running, target);
        const text = prompt(WORDS[index + 1] ?? "");
        const answered = await stage(fixture, use, async () => ({
          session,
          turn: await sendTurn(fixture, session, { text }),
        }));
        return { node: next, stages: [...earlier, answered] };
      },
      Promise.resolve({ node, stages: [first] }),
    );
    await writeFile(path, JSON.stringify({ ...run, stages }), { mode: 0o600 });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "the published maia-node installs the canary and the release before it and selects the older one before the Node is set up; a Session answers, then the story stops the Node, previews release update canary and confirms it with the printed confirmation, starts it and the same Session answers again, then the same with release use previous. The verifier checks each switch selected the release asked for and left a restore point naming the release it left and its target, the data verdict and restore of each switch hold together, the clean-up removed nothing and kept the selected and previous releases, maia node update check reports the running release and no available one, the CLI and the Node that answered run that release, the Session kept its history, every public package's canary and latest dist-tags name the canary, and the Node runs the older release at the end",
  prepare,
  series: "release-channels",
  story: "release-channels",
});
