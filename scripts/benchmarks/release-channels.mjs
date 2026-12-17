import { execFile, execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { RELEASE_PACKAGES } from "../release/npm-packages.mjs";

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
} from "./measure-node.mjs";
import { at, stopNode, storyStep } from "./onboarding-drive.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The release-channels story (upd.channels), on a default Node with the
 * stand-in as the signed-in agent. Before the Node first starts, the
 * published `maia-node` reads every public package's dist-tags, installs
 * the canary and the release before it (`maia-node release install`), and
 * selects the older one (`release use`); `maia` and `maia-node` then run
 * the Maia home's launchers, as on a person's PATH. The runner sets the
 * Node up on the older release and a Session answers. The story then stops the Node,
 * selects `canary`, starts it, and the same Session answers a new turn;
 * then again with `previous`. It records what the CLI answered at each step
 * for the verifier.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ applied: unknown; asked: string; selected: unknown }>} Use one `release use` and the selection `release status` then reads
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
const called = (fixture, program, arguments_) =>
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

/** `maia-node <arguments> --json`, as the fixture's PATH finds it. @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ */
export const maiaNode = async (fixture, arguments_) => {
  const { code, stderr, stdout } = await called(
    fixture,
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

/**
 * `release use <target>` on the stopped profile, and the selection that
 * `release status` reads after it. @param {Guarded} fixture @param {string} target @returns {Promise<Use>}
 */
const switched = async (fixture, target) => {
  const use = await maiaNode(fixture, [
    "release",
    "use",
    target,
    "--profile",
    PROFILE,
    "--yes",
  ]);
  const status = await maiaNode(fixture, ["release", "status"]);
  return {
    applied: at(use, ["applied"]),
    asked: target,
    selected: at(status, ["selected"]),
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
  const history = await cli(fixture, ["session", "history", "read", session]);
  const messages =
    /** @type {ReadonlyArray<{ role: string; text: string }>} */ (
      at(history, ["messages"]) ?? []
    ).map(({ role, text }) => ({ role, text }));
  return {
    after,
    cli: { commit: at(version, ["commit"]), version: at(version, ["version"]) },
    history: messages,
    node,
    session,
    turn,
    use,
  };
};

/**
 * Stops `node` by its PID, selects `target` and starts the Node again.
 * @param {Guarded} fixture @param {RunningNode} node @param {string} target
 */
const restartedOn = async (fixture, node, target) => {
  await stopNode(node.pid);
  forget(fixture, node.pid);
  const use = await switched(fixture, target);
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
  note: "the published maia-node installs the canary and the release before it and selects the older one before the Node is set up; a Session answers, then the story stops the Node, selects canary, starts it and the same Session answers again, then the same with previous. The verifier checks each switch selected the release asked for, the CLI and the Node that answered run that release, the Session kept its history, every public package's canary and latest dist-tags name the canary, and the Node runs the older release at the end",
  prepare,
  series: "release-channels",
  story: "release-channels",
});
