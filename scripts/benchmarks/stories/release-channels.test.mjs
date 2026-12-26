import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";

/**
 * The release-channels verifier on what a published canary did and
 * answered, recorded once: the runner's record of the run and the replies
 * the CLI gave the verifier's own reads. Each case changes one recorded
 * value and must fail the verifier for its own reason.
 *
 * @typedef {Readonly<{ body: unknown; status?: number }>} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ commit: string; pid: number }} Node
 * @typedef {{ role: string; text: string }} Message
 * @typedef {{ backups: string[]; ended: boolean; release?: string; state?: string; to?: string; version?: string }} Mark
 * @typedef {{ applied: boolean; confirmation: boolean; selected: string; state: string }} Preview
 * @typedef {{ kept?: Array<{ reason: string; version: string }>; removed?: string[] }} Pruned
 * @typedef {{ applied: boolean; asked: string; mark?: Mark; preview?: Preview; pruned: Pruned; restore: boolean; restored: boolean; selected: { previous?: string; version: string }; state?: string; verdict: string }} Use
 * @typedef {{ after: Node; check?: { available: string | null; current: string }; cli: { commit: string; version: string }; history: Message[]; node: Node; session: string; turn: string; use: Use }} Stage
 * @typedef {{ installs: Array<{ asked: string; version: string }>; older: string; stages: Stage[]; tags: Record<string, { canary: string; latest: string }> }} Run
 * @typedef {Readonly<{ record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change to the recording
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/release-channels.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/updates/release-channels.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-release-channels-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/** @param {Run} run */
const newerOf = (run) => String(run.installs[1]?.version);
/** A stage of the run, which the cases change in place. @param {Run} run @param {number} index */
const stageOf = (run, index) => /** @type {Stage} */ (run.stages[index]);

/** A stage's switch, which the cases change in place. @param {Run} run @param {number} index */
const useOf = (run, index) => stageOf(run, index).use;
/** A switch's restore point. @param {Run} run @param {number} index */
const markOf = (run, index) => /** @type {Mark} */ (useOf(run, index).mark);
/** A stage's update check. @param {Run} run @param {number} index */
const checkOf = (run, index) =>
  /** @type {{ available: string | null; current: string }} */ (
    stageOf(run, index).check
  );
/** The canary update's preview. @param {Run} run */
const previewOf = (run) => /** @type {Preview} */ (useOf(run, 1).preview);

/**
 * The update to the canary migrated the data, and the switch back
 * restored its backup. @param {Run} run
 */
const migratedBack = (run) => {
  useOf(run, 1).verdict = "migrates";
  Object.assign(useOf(run, 2), {
    restore: true,
    restored: true,
    verdict: "newer",
  });
};

/**
 * The verifier's exit status and reason on the recorded run and replies,
 * each changed first by `change`; without `record` the run has no record.
 * @param {Change} [change]
 */
const verdict = ({ record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  const replies = join(folder, "replies");
  mkdirSync(replies);
  /** @type {World} */
  const changedWorld = JSON.parse(JSON.stringify(recorded.world));
  world?.(changedWorld);
  changedWorld.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  /** @type {Run} */
  const changedRun = JSON.parse(JSON.stringify(recorded.record));
  run?.(changedRun);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(changedRun));
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: replies,
      ["MAIA_BENCH_CLI"]: cli,
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** The reply the recorded world gives `key`, to change in place. @param {World} world @param {string} key */
const replyOf = (world, key) => {
  const found = world.find(([name]) => name === key);
  assert.ok(found !== undefined, key);
  return /** @type {{ body: { result: Record<string, unknown> } }} */ (
    found[1]
  );
};

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const MISTAKES = [
  [
    "a switch that lost the Session",
    {
      run: (run) => {
        stageOf(run, 1).session = "session_other";
      },
    },
    /release use canary lost the Session/u,
  ],
  [
    "a switch that lost the earlier turns",
    {
      run: (run) => {
        stageOf(run, 1).history.splice(0, 2);
      },
    },
    /after release use canary: the history holds/u,
  ],
  [
    "an answer on the older release after selecting the canary",
    {
      run: (run) => {
        const [older, newer] = [stageOf(run, 0), stageOf(run, 1)];
        newer.node = { ...older.node };
        newer.after = { ...older.node };
      },
    },
    /after release use canary the turn was answered by the Node of build/u,
  ],
  [
    "another Node that answered the turn",
    {
      run: (run) => {
        stageOf(run, 2).after.pid += 1;
      },
    },
    /after release use previous the turn was answered by/u,
  ],
  [
    "a CLI left on the older release",
    {
      run: (run) => {
        stageOf(run, 1).cli.version = run.older;
      },
    },
    /after release use canary the CLI is/u,
  ],
  [
    "a rollback to the wrong release",
    {
      run: (run) => {
        stageOf(run, 2).use.selected.version = newerOf(run);
      },
    },
    /release use previous selected/u,
  ],
  [
    "a rollback that names the wrong previous release",
    {
      run: (run) => {
        stageOf(run, 2).use.selected.previous = run.older;
      },
    },
    /as the previous release, not/u,
  ],
  [
    "a switch that applied nothing",
    {
      run: (run) => {
        stageOf(run, 1).use.applied = false;
      },
    },
    /release use canary selected/u,
  ],
  [
    "a switch that kept the running Node",
    {
      run: (run) => {
        const [older, newer] = [stageOf(run, 0), stageOf(run, 1)];
        newer.node.pid = older.node.pid;
        newer.after.pid = older.node.pid;
      },
    },
    /release use canary kept the Node/u,
  ],
  [
    "a switch that started the same build again",
    {
      run: (run) => {
        const [older, newer] = [stageOf(run, 0), stageOf(run, 1)];
        newer.node.commit = older.node.commit;
        newer.after.commit = older.node.commit;
        newer.cli.commit = older.node.commit;
      },
    },
    /release use canary kept the Node \d+ of build/u,
  ],
  [
    "a switch that replayed a message",
    {
      run: (run) => {
        const { history } = stageOf(run, 1);
        history.push({ role: "user", text: "Reply with basil." });
      },
    },
    /after release use canary: the history holds/u,
  ],
  [
    "a switch that answered a turn twice",
    {
      run: (run) => {
        const { history } = stageOf(run, 1);
        history.push({ role: "assistant", text: "Heard: Reply with basil." });
      },
    },
    /after release use canary: the answers are/u,
  ],
  [
    "a package whose canary tag lags",
    {
      run: (run) => {
        const tags = /** @type {{ canary: string }} */ (
          run.tags["@maiaos/sdk"]
        );
        tags.canary = run.older;
      },
    },
    /the dist-tags do not move together: @maiaos\/sdk/u,
  ],
  [
    "a latest tag behind the canary",
    {
      run: (run) => {
        const tags = /** @type {{ latest: string }} */ (
          run.tags["@maiaos/cli"]
        );
        tags.latest = run.older;
      },
    },
    /the dist-tags do not move together: @maiaos\/cli/u,
  ],
  [
    "an older release that installed as another",
    {
      run: (run) => {
        const [first] = run.installs;
        if (first !== undefined) first.version = newerOf(run);
      },
    },
    /installed .*, beside the canary/u,
  ],
  [
    "a run that stopped after two releases",
    {
      run: (run) => {
        run.stages.splice(2);
      },
    },
    /the run has 2 stages, not 3/u,
  ],
  [
    "an answer that holds another stage's word",
    {
      run: (run) => {
        const answer = stageOf(run, 2).history.findLast(
          ({ role }) => role === "assistant",
        );
        if (answer !== undefined) answer.text = "Heard: Reply with basil.";
      },
    },
    /after release use previous: the answers are/u,
  ],
  [
    "a canary that named no build",
    {
      run: (run) => {
        const stage = /** @type {Record<string, Record<string, unknown>>} */ (
          /** @type {unknown} */ (stageOf(run, 1))
        );
        ["cli", "node", "after"].forEach((part) => {
          delete stage[part]?.commit;
        });
      },
    },
    /after release use canary the CLI names no build or the Node no PID/u,
  ],
  [
    "Nodes that named no PID",
    {
      run: (run) => {
        [0, 2].forEach((index) => {
          const stage = /** @type {Record<string, Record<string, unknown>>} */ (
            /** @type {unknown} */ (stageOf(run, index))
          );
          delete stage.node?.pid;
          delete stage.after?.pid;
        });
      },
    },
    /the CLI names no build or the Node no PID/u,
  ],
  [
    "a rollback to a third build",
    {
      run: (run) => {
        const stage = stageOf(run, 2);
        const third = "0".repeat(40);
        stage.cli.commit = third;
        stage.node.commit = third;
        stage.after.commit = third;
      },
      world: (world) => {
        replyOf(world, "version").body.result.commit = "0".repeat(40);
        replyOf(world, "status").body.result.commit = "0".repeat(40);
      },
    },
    /release use previous returned to build 0+, not/u,
  ],
  [
    "a canary named by empty tags",
    {
      run: (run) => {
        const [, canary] = run.installs;
        if (canary !== undefined) canary.version = "";
        Object.values(run.tags).forEach((tags) => {
          tags.canary = "";
          tags.latest = "";
        });
        stageOf(run, 1).use.selected.version = "";
        stageOf(run, 1).cli.version = "";
        stageOf(run, 2).use.selected.previous = "";
      },
    },
    /the run names no canary or no release before it/u,
  ],
  [
    "a Session named by an empty ID",
    {
      run: (run) => {
        run.stages.forEach((stage) => {
          stage.session = "";
        });
      },
    },
    /release use \S+ lost the Session/u,
  ],
  [
    "a switch to the canary that names the wrong previous release",
    {
      run: (run) => {
        stageOf(run, 1).use.selected.previous = newerOf(run);
      },
    },
    /release use canary names \S+ as the previous release/u,
  ],
  [
    "another Node than the last one at the end",
    {
      world: (world) => {
        replyOf(world, "status").body.result.pid = stageOf(
          recorded.record,
          0,
        ).node.pid;
      },
    },
    /the Node runs build \S+ as \d+ and the CLI \S+ at the end, not \S+ as \d+/u,
  ],
  [
    "a run that names no release before the canary",
    {
      run: (run) => {
        run.older = "";
        const [first] = run.installs;
        if (first !== undefined)
          Object.assign(first, { asked: "", version: "" });
        [0, 2].forEach((index) => {
          const stage = stageOf(run, index);
          stage.use.selected.version = "";
          stage.cli.version = "";
        });
        stageOf(run, 0).use.asked = "";
        stageOf(run, 1).use.selected.previous = "";
      },
      world: (world) => {
        replyOf(world, "version").body.result.version = "";
      },
    },
    /no release before it: 0\.1\.0-canary\.\d+, $/u,
  ],
  [
    "a Node whose PID is 0",
    {
      run: (run) => {
        const stage = stageOf(run, 1);
        stage.node.pid = 0;
        stage.after.pid = 0;
      },
    },
    /after release use canary the CLI names no build or the Node no PID/u,
  ],
  [
    "a canary installed by its version, not by the channel",
    {
      run: (run) => {
        const [, canary] = run.installs;
        if (canary !== undefined) canary.asked = canary.version;
      },
    },
    /the runner installed \S+, 0\.1\.0-canary\.\d+, not/u,
  ],
  [
    "an older release installed under another name",
    {
      run: (run) => {
        const [first] = run.installs;
        if (first !== undefined) first.asked = "0.1.0-canary.1";
      },
    },
    /the runner installed 0\.1\.0-canary\.1, canary, not/u,
  ],
  [
    "an older release that is the canary",
    {
      run: (run) => {
        const newer = newerOf(run);
        const [first] = run.installs;
        if (first !== undefined)
          Object.assign(first, { asked: newer, version: newer });
        run.older = newer;
      },
    },
    /release install (\S+) installed \1, beside the canary \1/u,
  ],
  [
    "a runner that installed the canary first under the older release's name",
    {
      run: (run) => {
        const [first, second] = run.installs;
        if (first !== undefined && second !== undefined)
          [first.asked, second.asked] = [second.asked, first.asked];
      },
    },
    /the runner installed canary, 0\.1\.0-canary\.\d+, not/u,
  ],
  [
    "a switch that asked for the canary by its version",
    {
      run: (run) => {
        stageOf(run, 1).use.asked = newerOf(run);
      },
    },
    /^release use 0\.1\.0-canary\.\d+ selected/u,
  ],
  [
    "another build that answered than the one read before the turn",
    {
      run: (run) => {
        stageOf(run, 1).after.commit = stageOf(run, 0).node.commit;
      },
    },
    /after release use canary the turn was answered by the Node of build/u,
  ],
  [
    "a CLI and a Node on a third build at the end",
    {
      world: (world) => {
        replyOf(world, "version").body.result.commit = "0".repeat(40);
        replyOf(world, "status").body.result.commit = "0".repeat(40);
      },
    },
    /the Node runs build 0+ as \d+ and the CLI/u,
  ],
  [
    "a canary whose build is only spaces",
    {
      run: (run) => {
        const stage = stageOf(run, 1);
        stage.cli.commit = " ";
        stage.node.commit = " ";
        stage.after.commit = " ";
      },
    },
    /after release use canary the CLI names no build or the Node no PID/u,
  ],
  [
    "a Node on the canary at the end",
    {
      world: (world) => {
        replyOf(world, "version").body.result.version = "0.1.0";
      },
    },
    /at the end, not/u,
  ],
  [
    "a Node on another build than the CLI at the end",
    {
      world: (world) => {
        replyOf(world, "status").body.result.commit = String(
          recorded.record.stages[1]?.node.commit,
        );
      },
    },
    /the Node runs build \S+ as \d+ and the CLI/u,
  ],
  [
    "a Session that lost a turn by the end",
    {
      world: (world) => {
        const key = `session history read ${String(recorded.record.stages[0]?.session)}`;
        const read = /** @type {{ messages: unknown[] }} */ (
          replyOf(world, key).body.result.result
        );
        read.messages = read.messages.slice(2);
      },
    },
    /at the end: the history holds/u,
  ],
];

/** Mistakes in what each switch left: its restore point, its data, its clean-up, the update's preview and the update check. @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const SWITCH_MISTAKES = [
  [
    "a first selection that asked for the canary",
    {
      run: (run) => {
        useOf(run, 0).asked = "canary";
      },
    },
    /release use canary selected/u,
  ],
  [
    "a restore point that names the switch to the canary backwards",
    {
      run: (run) => {
        Object.assign(markOf(run, 1), {
          release: newerOf(run),
          to: run.older,
        });
      },
    },
    /the restore point after release canary names 0\.1\.0-canary\.437 to 0\.1\.0-canary\.436/u,
  ],
  [
    "the restore point of the earlier switch left after the switch back",
    {
      run: (run) => {
        Object.assign(markOf(run, 2), { release: run.older, to: newerOf(run) });
      },
    },
    /the restore point after release previous names 0\.1\.0-canary\.436 to 0\.1\.0-canary\.437/u,
  ],
  [
    "a first selection whose restore point names a release it left",
    {
      run: (run) => {
        markOf(run, 0).release = newerOf(run);
      },
    },
    /names 0\.1\.0-canary\.437 to 0\.1\.0-canary\.436, not {2}to/u,
  ],
  [
    "no restore point recorded after the update",
    {
      run: (run) => {
        Reflect.deleteProperty(useOf(run, 1), "mark");
      },
    },
    /the restore point after release canary names undefined to undefined/u,
  ],
  [
    "a restore point with no end line",
    {
      run: (run) => {
        markOf(run, 2).ended = false;
      },
    },
    /after release previous lists \[\] and ends false/u,
  ],
  [
    "a restore point that lists the database as a backup",
    {
      run: (run) => {
        markOf(run, 1).backups = ["maia.sqlite"];
      },
    },
    /lists \["maia\.sqlite"\] and ends true/u,
  ],
  [
    "a restore point with no schema version once there is data",
    {
      run: (run) => {
        Reflect.deleteProperty(markOf(run, 1), "version");
      },
    },
    /after release canary names schema version undefined/u,
  ],
  [
    "a restore point that names another state directory",
    {
      run: (run) => {
        markOf(run, 2).state = "0123456789abcdef";
      },
    },
    /name 2 state directories/u,
  ],
  [
    "a restore point that records its state directory as a path",
    {
      run: (run) => {
        [0, 1, 2].forEach((index) => {
          markOf(run, index).state = "/state/maia";
        });
      },
    },
    /name 1 state directories, not the profile's one/u,
  ],
  [
    "the first selection planned a restore",
    {
      run: (run) => {
        useOf(run, 0).restore = true;
      },
    },
    /release 0\.1\.0-canary\.436 planned a restore or restored data/u,
  ],
  [
    "the update to the canary restored data",
    {
      run: (run) => {
        useOf(run, 1).restored = true;
      },
    },
    /release canary planned a restore or restored data/u,
  ],
  [
    "the canary read the data as newer and was still selected",
    {
      run: (run) => {
        useOf(run, 1).verdict = "newer";
      },
    },
    /read the data as newer, not migrates or readable/u,
  ],
  [
    "a switch back after a migration that restored nothing",
    {
      run: (run) => {
        migratedBack(run);
        useOf(run, 2).restored = false;
      },
    },
    /as migrates, release use previous read it as newer, planned true and restored false/u,
  ],
  [
    "a switch back after a migration that planned no restore",
    {
      run: (run) => {
        migratedBack(run);
        useOf(run, 2).restore = false;
      },
    },
    /planned false and restored true/u,
  ],
  [
    "a switch back that restored data the canary read unchanged",
    {
      run: (run) => {
        useOf(run, 2).restored = true;
      },
    },
    /as readable, release use previous read it as readable, planned false and restored true/u,
  ],
  [
    "a switch back that reads the data as newer though nothing migrated",
    {
      run: (run) => {
        useOf(run, 2).verdict = "newer";
      },
    },
    /as readable, release use previous read it as newer/u,
  ],
  [
    "a switch back that left the data at the canary's schema",
    {
      run: (run) => {
        migratedBack(run);
        markOf(run, 2).version = "158";
      },
    },
    /left the data at schema 158, not 157/u,
  ],
  [
    "a clean-up that removed the release left",
    {
      run: (run) => {
        useOf(run, 1).pruned.removed = [run.older];
      },
    },
    /release canary removed \["0\.1\.0-canary\.436"\]/u,
  ],
  [
    "a clean-up that reported nothing",
    {
      run: (run) => {
        useOf(run, 2).pruned = {};
      },
    },
    /release previous removed undefined/u,
  ],
  [
    "the canary kept after the switch back for another reason than previous",
    {
      run: (run) => {
        useOf(run, 2).pruned.kept = [
          { reason: "selected", version: run.older },
          { reason: "the newest installed build", version: newerOf(run) },
        ];
      },
    },
    /release previous kept .*, not 0\.1\.0-canary\.436 as selected and 0\.1\.0-canary\.437 as previous/u,
  ],
  [
    "the first selection not kept as selected",
    {
      run: (run) => {
        useOf(run, 0).pruned.kept = [
          { reason: "the newest installed build", version: newerOf(run) },
        ];
      },
    },
    /release 0\.1\.0-canary\.436 kept .*, not 0\.1\.0-canary\.436 as selected/u,
  ],
  [
    "the canary not kept after the first selection",
    {
      run: (run) => {
        useOf(run, 0).pruned.kept = [
          { reason: "selected", version: run.older },
        ];
      },
    },
    /release 0\.1\.0-canary\.436 kept .*, not 0\.1\.0-canary\.436 as selected and 0\.1\.0-canary\.437 as previous/u,
  ],
  [
    "an update preview that already switched",
    {
      run: (run) => {
        Object.assign(previewOf(run), {
          applied: true,
          selected: newerOf(run),
        });
      },
    },
    /the release update canary preview applied true/u,
  ],
  [
    "an update preview that reports another state",
    {
      run: (run) => {
        previewOf(run).state = "selected_pending_restart";
      },
    },
    /preview applied false as selected_pending_restart/u,
  ],
  [
    "an update preview that printed no confirmation",
    {
      run: (run) => {
        previewOf(run).confirmation = false;
      },
    },
    /printed a confirmation false/u,
  ],
  [
    "an update preview that left the canary selected",
    {
      run: (run) => {
        previewOf(run).selected = newerOf(run);
      },
    },
    /and left 0\.1\.0-canary\.437 selected/u,
  ],
  [
    "no update preview recorded",
    {
      run: (run) => {
        Reflect.deleteProperty(useOf(run, 1), "preview");
      },
    },
    /preview applied undefined as undefined/u,
  ],
  [
    "an update the confirmation did not apply",
    {
      run: (run) => {
        useOf(run, 1).state = "planned";
      },
    },
    /the confirmed release update canary is planned, not selected_pending_restart/u,
  ],
  [
    "an update check that reports the release before the switch",
    {
      run: (run) => {
        checkOf(run, 1).current = run.older;
      },
    },
    /after release use canary maia node update check reports 0\.1\.0-canary\.436 running/u,
  ],
  [
    "an update check that invents an available release",
    {
      run: (run) => {
        checkOf(run, 0).available = "0.1.0-canary.999";
      },
    },
    /and 0\.1\.0-canary\.999 available, not 0\.1\.0-canary\.436 and none/u,
  ],
  [
    "no update check recorded",
    {
      run: (run) => {
        Reflect.deleteProperty(stageOf(run, 2), "check");
      },
    },
    /maia node update check reports undefined running/u,
  ],
  [
    "a restore point after the switch back that names the canary as its target",
    {
      run: (run) => {
        markOf(run, 2).to = newerOf(run);
      },
    },
    /after release previous names 0\.1\.0-canary\.437 to 0\.1\.0-canary\.437, not 0\.1\.0-canary\.437 to 0\.1\.0-canary\.436/u,
  ],
  [
    "a restore point whose schema version is not a number",
    {
      run: (run) => {
        markOf(run, 1).version = "unknown";
      },
    },
    /after release canary names schema version unknown/u,
  ],
  [
    "a switch back after a migration that read the data as readable",
    {
      run: (run) => {
        migratedBack(run);
        useOf(run, 2).verdict = "readable";
      },
    },
    /as migrates, release use previous read it as readable, planned true and restored true/u,
  ],
  [
    "a switch back that planned a restore of data the canary read unchanged",
    {
      run: (run) => {
        useOf(run, 2).restore = true;
      },
    },
    /as readable, release use previous read it as readable, planned true and restored false/u,
  ],
  [
    "a clean-up that reports its removals as text",
    {
      run: (run) => {
        Object.assign(useOf(run, 1).pruned, { removed: "" });
      },
    },
    /release canary removed ""/u,
  ],
  [
    "an update preview that applied the update",
    {
      run: (run) => {
        previewOf(run).applied = true;
      },
    },
    /preview applied true as planned/u,
  ],
];

void test("the release-channels run recorded from a canary passes, and fails on a lost Session or turn, an answer on another release, a rollback to the wrong release, tags that do not move together, or a missing stage", () => {
  const green = verdict();
  assert.equal(green.status, 0, green.reason);
  [...MISTAKES, ...SWITCH_MISTAKES].forEach(([what, change, reason]) => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, `${what} still passes`);
    assert.match(said, reason, what);
  });
  assert.equal(verdict({ record: false }).status, 3);
});

void test("a switch back that restored the backup after the canary migrated the data passes", () => {
  const migrated = verdict({ run: migratedBack });
  assert.equal(migrated.status, 0, migrated.reason);
});
