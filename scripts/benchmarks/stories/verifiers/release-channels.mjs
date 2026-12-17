import { readFileSync } from "node:fs";

import { RELEASE_PACKAGES } from "../../../release/npm-packages.mjs";
import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner did, from the record it writes (`MAIA_BENCH_EXPECTED`, a
 * JSON file): every public package's dist-tags, the two releases
 * `maia-node release install` installed, and one stage per release the
 * Session answered on, each with the `release use` that selected it, the
 * CLI's version, the Node before and after the turn, the turn and the
 * Session's history after it.
 * @typedef {Readonly<{ commit?: unknown; pid?: unknown }>} Node
 * @typedef {Readonly<{ previous?: unknown; version?: unknown }>} Selected
 * @typedef {Readonly<{ backups: ReadonlyArray<unknown>; ended?: unknown; release?: unknown; state?: unknown; to?: unknown; version?: unknown }>} Mark
 * @typedef {Readonly<{ kept?: unknown; removed?: unknown }>} Pruned
 * @typedef {Readonly<{ applied?: unknown; confirmation?: unknown; selected?: unknown; state?: unknown }>} Preview
 * @typedef {Readonly<{ applied?: unknown; asked: string; mark?: Mark; preview?: Preview; pruned?: Pruned; restore?: unknown; restored?: unknown; selected?: Selected; state?: unknown; verdict?: unknown }>} Use
 * @typedef {Readonly<{ role: string; text: string }>} Message
 * @typedef {Readonly<{ after: Node; cli: Readonly<{ commit?: unknown; version?: unknown }>; check?: Readonly<{ available?: unknown; current?: unknown }>; history: ReadonlyArray<Message>; node: Node; session: string; turn: string; use: Use }>} Stage
 * @typedef {Readonly<{ installs: ReadonlyArray<Readonly<{ asked: string; version?: unknown }>>; older: string; stages: ReadonlyArray<Stage>; tags: Readonly<Record<string, Readonly<{ canary?: unknown; latest?: unknown }>>> }>} Run
 */

/** Each stage's word and what it asked `release use` for. */
const WORDS = ["apricot", "basil", "cedar"];
const ASKED = ["older", "canary", "previous"];

/** A value the record names: a string with more than spaces. @param {unknown} value */
const named = (value) => typeof value === "string" && value.trim() !== "";
/** A migration backup a restore point lists. */
const BACKUP = /^migration-v\d+-[\da-f]{32}\.sqlite$/u;
/** The first 16 hex digits of a SHA-256, as the runner records a path. */
const DIGEST = /^[\da-f]{16}$/u;
/** A process the record names: a positive integer. @param {unknown} value */
const running = (value) => Number.isInteger(value) && Number(value) > 0;

/** @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined)
    unsupported("no record of the run names the releases to check");
  /** @type {Run} */
  const record = JSON.parse(readFileSync(path, "utf8"));
  return record;
};

/**
 * Every public package's `canary` and `latest` tags name the canary that
 * `release install canary` installed, and the release before it installed
 * as itself. @param {Run} run @returns {string} the canary
 */
const tagsTogether = ({ installs, older, tags }) => {
  const [before, canary] = installs;
  expect(
    named(canary?.version) && named(older),
    `the run names no canary or no release before it: ${String(canary?.version)}, ${older}`,
  );
  const newer = String(canary?.version);
  expect(
    canary?.asked === "canary" && before?.asked === older,
    `the runner installed ${installs.map(({ asked }) => asked).join(", ")}, not ${older} and canary`,
  );
  expect(
    before?.version === older && older !== newer,
    `release install ${older} installed ${String(before?.version)}, beside the canary ${newer}`,
  );
  RELEASE_PACKAGES.forEach(({ id }) => {
    const tag = tags[id];
    expect(
      tag?.canary === newer && tag.latest === newer,
      `the dist-tags do not move together: ${id} canary ${String(tag?.canary)}, latest ${String(tag?.latest)}, not ${newer}`,
    );
  });
  return newer;
};

/**
 * A history that holds the first `count` stages' messages in order, each
 * answered with its own word. @param {ReadonlyArray<Message>} messages @param {number} count @param {string} what
 */
const heldTurns = (messages, count, what) => {
  const asked = messages.filter(({ role }) => role === "user");
  const answers = messages.filter(({ role }) => role === "assistant");
  const words = WORDS.slice(0, count);
  expect(
    asked.length === count &&
      words.every(
        (word, index) => asked[index]?.text === `Reply with ${word}.`,
      ),
    `${what}: the history holds ${asked.map(({ text }) => JSON.stringify(text)).join(", ")}, not the ${String(count)} messages sent`,
  );
  expect(
    answers.length === count &&
      words.every((word, index) => answers[index]?.text.includes(word)),
    `${what}: the answers are ${answers.map(({ text }) => JSON.stringify(text)).join(", ")}`,
  );
};

/**
 * A run's releases: the canary, the release before it and the Session of
 * its first stage.
 * @typedef {Readonly<{ newer: string; older: string; session: string | undefined }>} Releases
 */

/**
 * `release use` selected the release asked for, and `previous` names the
 * release it left: the older one for `canary`, the canary for `previous`. @param {Releases} releases @param {Use} use
 * @param {number} index @returns {string} the release the stage runs
 */
const selectedAsAsked = ({ newer, older }, use, index) => {
  const expected = index === 1 ? newer : older;
  const what = `release use ${use.asked}`;
  expect(
    use.asked === (index === 0 ? older : ASKED[index]) &&
      use.applied === true &&
      use.selected?.version === expected,
    `${what} selected ${String(use.selected?.version)}, not ${expected}`,
  );
  const left = index === 1 ? older : newer;
  expect(
    index === 0 || use.selected?.previous === left,
    `${what} names ${String(use.selected?.previous)} as the previous release, not ${left}`,
  );
  return expected;
};

/**
 * One stage: `release use` selects the release asked for, the CLI and the Node that
 * answered run it, the same Node answered the turn, and the same Session
 * kept its earlier turns. @param {Releases} releases @param {Stage} stage
 * @param {number} index
 */
const stageHeld = (releases, stage, index) => {
  const { after, check, cli, history, node, session, use } = stage;
  const expected = selectedAsAsked(releases, use, index);
  const what = `release use ${use.asked}`;
  expect(
    cli.version === expected,
    `after ${what} the CLI is ${String(cli.version)}, not ${expected}`,
  );
  expect(
    check?.current === expected && check.available === null,
    `after ${what} maia node update check reports ${String(check?.current)} running and ${String(check?.available)} available, not ${expected} and none`,
  );
  expect(
    [cli.commit, node.commit].every(named) && running(node.pid),
    `after ${what} the CLI names no build or the Node no PID: ${String(cli.commit)}, ${String(node.pid)}`,
  );
  expect(
    node.commit === cli.commit &&
      after.commit === node.commit &&
      after.pid === node.pid,
    `after ${what} the turn was answered by the Node of build ${String(after.commit)}, not ${String(cli.commit)} of ${expected}`,
  );
  expect(
    named(session) && session === releases.session,
    `${what} lost the Session: ${session}, not ${String(releases.session)}`,
  );
  heldTurns(history, index + 1, `after ${what}`);
};

/**
 * Each switch started another Node on another build. @param {ReadonlyArray<Stage>} stages
 */
const restarted = (stages) => {
  stages.slice(1).forEach(({ node, use }, index) => {
    const before = stages[index]?.node;
    expect(
      node.pid !== before?.pid && node.commit !== before?.commit,
      `release use ${use.asked} kept the Node ${String(node.pid)} of build ${String(node.commit)}`,
    );
  });
};

/**
 * One switch's restore point: the release it left and its target, an
 * `end` line, backups named as migration backups, and the schema version
 * of the data when the profile has data.
 * @param {Mark | undefined} mark @param {Readonly<{ asked: string; hasData: boolean; left?: string; target?: string }>} expected the switch, whether the profile has data, the release left and the target
 */
const markHeld = (mark, { asked, hasData, left, target }) => {
  const what = `the restore point after release ${asked}`;
  expect(
    mark !== undefined && mark.release === left && mark.to === target,
    `${what} names ${String(mark?.release)} to ${String(mark?.to)}, not ${String(left)} to ${String(target)}`,
  );
  expect(
    mark?.ended === true &&
      mark.backups.every(
        (name) => typeof name === "string" && BACKUP.test(name),
      ),
    `${what} lists ${JSON.stringify(mark?.backups)} and ends ${String(mark?.ended)}`,
  );
  expect(
    !hasData ||
      (typeof mark?.version === "string" && /^\d+$/u.test(mark.version)),
    `${what} names schema version ${String(mark?.version)}`,
  );
};

/**
 * Each switch left its own restore point: the release it left (none
 * before the first selection), its target, the one state directory of the
 * profile, the schema version of the data once there is data, backups
 * named as migration backups, and an `end` line. @param {Releases} releases @param {ReadonlyArray<Stage>} stages
 */
const marksLeft = ({ newer, older }, stages) => {
  const lefts = ["", older, newer];
  const targets = [older, newer, older];
  stages.forEach(({ use: { asked, mark } }, index) => {
    markHeld(mark, {
      asked,
      hasData: index > 0,
      left: lefts[index],
      target: targets[index],
    });
  });
  const states = new Set(stages.map(({ use }) => use.mark?.state));
  expect(
    states.size === 1 &&
      [...states].every(
        (state) => typeof state === "string" && DIGEST.test(state),
      ),
    `the restore points name ${String(states.size)} state directories, not the profile's one`,
  );
};

/**
 * The data each switch read holds together: no switch but the one back
 * restores anything; the update to the canary migrates the data or reads
 * it unchanged; the switch back then restores the backup, or restores
 * nothing, to the data's schema before the update. @param {ReadonlyArray<Stage>} stages
 */
const dataHeld = (stages) => {
  const [first, update, back] = stages.map(({ use }) => use);
  [first, update].forEach((use) => {
    expect(
      use?.restore === false && use.restored === false,
      `release ${String(use?.asked)} planned a restore or restored data`,
    );
  });
  const migrated = update?.verdict === "migrates";
  expect(
    migrated || update?.verdict === "readable",
    `the update to the canary read the data as ${String(update?.verdict)}, not migrates or readable`,
  );
  expect(
    migrated
      ? back?.verdict === "newer" &&
          back.restore === true &&
          back.restored === true
      : back?.verdict === "readable" &&
          back.restore === false &&
          back.restored === false,
    `after the canary read the data as ${migrated ? "migrates" : "readable"}, release use previous read it as ${String(back?.verdict)}, planned ${String(back?.restore)} and restored ${String(back?.restored)}`,
  );
  expect(
    back?.mark?.version === update?.mark?.version,
    `release use previous left the data at schema ${String(back?.mark?.version)}, not ${String(update?.mark?.version)} as before the update`,
  );
};

/** The reason a clean-up kept `version`. @param {Pruned | undefined} pruned @param {string} version */
const keptAs = (pruned, version) =>
  /** @type {ReadonlyArray<{ reason?: unknown; version?: unknown }>} */ (
    Array.isArray(pruned?.kept) ? pruned.kept : []
  ).find((each) => each.version === version)?.reason;

/**
 * Each switch's clean-up removed nothing and kept the selected release
 * and the previous one, which `release use previous` switches back to.
 * @param {Releases} releases @param {ReadonlyArray<Stage>} stages
 */
const cleanedUp = ({ newer, older }, stages) => {
  stages.forEach(({ use: { asked, pruned } }, index) => {
    const [selected, previous] = index === 1 ? [newer, older] : [older, newer];
    expect(
      Array.isArray(pruned?.removed) && pruned.removed.length === 0,
      `release ${asked} removed ${JSON.stringify(pruned?.removed)}`,
    );
    expect(
      keptAs(pruned, selected) === "selected" &&
        (index === 0
          ? keptAs(pruned, previous) !== undefined
          : keptAs(pruned, previous) === "previous"),
      `release ${asked} kept ${JSON.stringify(pruned?.kept)}, not ${selected} as selected and ${previous} as previous`,
    );
  });
};

/**
 * The canary came through `release update`: a preview that changed
 * nothing and printed an `<id>:<digest>` confirmation, then the update
 * that confirmation applied. @param {string} older @param {Use} use
 */
const updatePreviewed = (older, use) => {
  const { preview, state } = use;
  expect(
    preview?.applied === false &&
      preview.state === "planned" &&
      preview.confirmation === true &&
      preview.selected === older,
    `the release update canary preview applied ${String(preview?.applied)} as ${String(preview?.state)}, printed a confirmation ${String(preview?.confirmation)} and left ${String(preview?.selected)} selected`,
  );
  expect(
    state === "selected_pending_restart",
    `the confirmed release update canary is ${String(state)}, not selected_pending_restart`,
  );
};

/**
 * At the end the CLI runs the older release, and the Node that answered
 * last runs its build and holds every turn. @param {Run} run @param {Stage} last
 */
const heldAtEnd = (run, last) => {
  const { commit, version } =
    /** @type {Readonly<{ commit?: unknown; version?: unknown }>} */ (
      /** @type {unknown} */ (read("version"))
    );
  const status = /** @type {Readonly<{ commit?: unknown; pid?: unknown }>} */ (
    /** @type {unknown} */ (read("status"))
  );
  expect(
    version === run.older &&
      status.commit === commit &&
      commit === last.cli.commit &&
      status.pid === last.after.pid,
    `the Node runs build ${String(status.commit)} as ${String(status.pid)} and the CLI ${String(version)} at the end, not ${run.older} as ${String(last.after.pid)}`,
  );
  const { messages } = read("session", "history", "read", last.session);
  heldTurns(messages, 3, "at the end");
};

/**
 * Run against the Node of the release-channels story: the canary and the
 * release before it install side by side, every public package's tags
 * move together, each switch selects the release asked for, the Session
 * answers on it with its history kept, and the Node runs the older release
 * at the end.
 */
verify(import.meta.url, () => {
  const run = recorded();
  const newer = tagsTogether(run);
  expect(
    run.stages.length === 3,
    `the run has ${String(run.stages.length)} stages, not 3`,
  );
  const releases = { newer, older: run.older, session: run.stages[0]?.session };
  run.stages.forEach((stage, index) => {
    stageHeld(releases, stage, index);
  });
  restarted(run.stages);
  marksLeft(releases, run.stages);
  dataHeld(run.stages);
  cleanedUp(releases, run.stages);
  updatePreviewed(run.older, /** @type {Stage} */ (run.stages[1]).use);
  const last = /** @type {Stage} */ (run.stages[2]);
  const first = /** @type {Stage} */ (run.stages[0]);
  expect(
    last.cli.commit === first.cli.commit,
    `release use previous returned to build ${String(last.cli.commit)}, not ${String(first.cli.commit)} of ${run.older}`,
  );
  heldAtEnd(run, last);
});
