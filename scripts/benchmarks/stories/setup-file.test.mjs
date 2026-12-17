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
 * The setup-file verifier on one run: the runner's record and the replies
 * the Node gave the verifier's own reads, recorded from a run of this
 * checkout's build. Each case changes one value and must fail the
 * verifier for its own reason.
 *
 * @typedef {{ body: { ok: boolean; result: { result?: Record<string, unknown> } & Record<string, unknown> }; status?: number }} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ code: number | null; error?: { code?: string; message?: string }; ok?: boolean; output: string }} Exit
 * @typedef {{ connections: number; projects: number }} Count
 * @typedef {{ digest?: string; noProject?: string; project?: string; steps: string[] }} Plan
 * @typedef {{ applied: { code: number; project?: string }; counts: Record<string, Count>; digests: Array<string | undefined>; optedOut: Plan; outside: Plan; planted: string; previewed: Plan; readerStatus: number; refused: Record<string, Exit>; repeat: { after: string[]; before: unknown[]; code: number; output: string }; slots?: number }} Run
 * @typedef {Readonly<{ record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/setup-file.mjs");
const fake = join(here, "../../fixtures/bench-stories/fake-maia.sh");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/setup-file.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-setup-file-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/** A deep copy of recorded JSON. @template T @param {T} value @returns {T} */
const copied = (value) => {
  /** @type {T} */
  const copy = JSON.parse(JSON.stringify(value));
  return copy;
};

/** The replies folder the fake CLI reads. @param {string} folder @param {World} world */
const repliesIn = (folder, world) => {
  const replies = join(folder, "replies");
  mkdirSync(replies);
  world.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  return replies;
};

/**
 * The verifier's exit status and reason on the recorded run and replies,
 * each changed first by `change`; without `record` the run has no record.
 * @param {Change} [change]
 */
const verdict = ({ record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  const changedWorld = copied(recorded.world);
  world?.(changedWorld);
  const changedRun = copied(recorded.record);
  run?.(changedRun);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(changedRun));
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: repliesIn(folder, changedWorld),
      ["MAIA_BENCH_CLI"]: cli,
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** The refusal `name`, to change in place. @param {Run} run @param {string} name */
const refusalOf = (run, name) => {
  const found = run.refused[name];
  assert.ok(found !== undefined, name);
  return found;
};

/** The list the Node answered to `key`, to change in place. @param {World} world @param {string} key */
const itemsOf = (world, key) => {
  const found = world.find(([name]) => name === key);
  assert.ok(found !== undefined, key);
  const { result } = found[1].body;
  return /** @type {Array<Record<string, unknown>>} */ (
    (result.result ?? result).items
  );
};

/** The one codex-cli account the Node lists, to change in place. @param {World} world */
const accountOf = (world) => {
  const [account] = itemsOf(world, "connection list");
  assert.ok(account !== undefined);
  return account;
};

/** `text` as a pattern that matches it as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

const PROJECT = recorded.record.applied.project ?? "";
const GRANTS = `connection grant list --project ${PROJECT}`;

/** A change to the refusal `name`. @param {string} name @param {(refusal: Exit) => void} change @returns {Change} */
const onRefusal = (name, change) => ({
  run: (run) => {
    change(refusalOf(run, name));
  },
});

/**
 * One mistake per check of the refusal `name`: its exit code, `ok`, its
 * error code and the planted value.
 * @param {string} name @param {Exit} exit
 * @returns {ReadonlyArray<readonly [string, Change, RegExp]>}
 */
const mistakesOf = (name, exit) => [
  [
    `${name} exiting 0`,
    onRefusal(name, (refusal) => Object.assign(refusal, { code: 0 })),
    literally(`the ${name} setup exited 0, not ${String(exit.code)}`),
  ],
  [
    `${name} printing ok: true`,
    onRefusal(name, (refusal) => Object.assign(refusal, { ok: true })),
    literally(`the ${name} setup printed no ok: false`),
  ],
  [
    `${name} failing for another code`,
    onRefusal(name, (refusal) => {
      refusal.error = { ...refusal.error, code: "internal_error" };
    }),
    literally(`the ${name} setup failed internal_error`),
  ],
  [
    `${name} printing the planted value`,
    onRefusal(name, (refusal) => {
      refusal.output += recorded.record.planted;
    }),
    literally(`the ${name} setup printed the planted value`),
  ],
];

/** Every refusal the record holds, each with its mistakes (`mistakesOf`) and a record without it. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const REFUSAL_MISTAKES = Object.entries(recorded.record.refused).flatMap(
  ([name, exit]) => [
    ...mistakesOf(name, exit),
    [
      `no ${name} refusal`,
      { run: (run) => Reflect.deleteProperty(run.refused, name) },
      literally(`the run recorded no ${name} refusal`),
    ],
  ],
);

/** The words each refusal's message must say, as the verifier lists them. */
const WORDS = /** @type {ReadonlyArray<readonly [string, string]>} */ ([
  ["folder", "must name a file of at most 8192 bytes"],
  ["tooBig", "must name a file of at most 8192 bytes"],
  ["notJson", "must hold one JSON document"],
  ["unknownKey", 'must not hold the key "fake_unknown_key"'],
  ["version", 'must hold { "version": 1'],
  ["executor", 'must hold { "version": 1'],
  ["maxSessions", 'must hold { "version": 1'],
  ["withMaxSessions", "Use one of '--config' or '--max-sessions'"],
  ["unattended", "No person can confirm here"],
  ["unattended", "'--dry-run'"],
  ["unattended", "'--confirm-stdin'"],
  ["unattended", "'--yes'"],
  [
    "projectUnderNoProject",
    "The piped plan does not match its digest or the file",
  ],
  ["changedChoices", "The piped plan does not match its digest or the file"],
  ["machineChanged", "changed since the preview"],
  ["needsPerson", "Setup needs a person for claude-code"],
  ["reader", "connection.system.preview"],
]);

/** A message without one word it must say. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const WORD_MISTAKES = WORDS.map(([name, word]) => [
  `${name} not saying ${word}`,
  {
    run: (run) => {
      const refusal = refusalOf(run, name);
      refusal.error = {
        ...refusal.error,
        message: String(refusal.error?.message).replaceAll(word, ""),
      };
    },
  },
  literally(
    `the ${name} setup's message does not say ${JSON.stringify([word])}`,
  ),
]);

/** A change to a count the run recorded. @param {string} name @param {Partial<Count>} count @returns {Change} */
const counted = (name, count) => ({
  run: (run) => {
    const found = run.counts[name];
    assert.ok(found !== undefined, name);
    run.counts[name] = { ...found, ...count };
  },
});

/** A change to a plan the run recorded. @param {"optedOut" | "outside" | "previewed"} name @param {Partial<Plan>} plan @returns {Change} */
const planned = (name, plan) => ({
  run: (run) => {
    run[name] = { ...run[name], ...plan };
  },
});

/** What the record says beside the refusals. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const RECORD_MISTAKES = [
  [
    "no planted value",
    {
      run: (run) => {
        run.planted = "";
      },
    },
    /the run recorded no planted value/u,
  ],
  [
    "a reader pairing that cannot read",
    {
      run: (run) => {
        run.readerStatus = 77;
      },
    },
    /the reader pairing's own read exited 77/u,
  ],
  [
    "no first digest",
    {
      run: (run) => {
        run.digests = [undefined, undefined, run.digests[2]];
      },
    },
    /the run recorded no digest of its previews/u,
  ],
  [
    "no digest under another command ID",
    {
      run: (run) => {
        run.digests[2] = undefined;
      },
    },
    /the run recorded no digest of its previews/u,
  ],
  [
    "two digests for one command ID",
    {
      run: (run) => {
        run.digests[1] = run.digests[2];
      },
    },
    /two previews with the same command ID gave two digests/u,
  ],
  [
    "one digest for two command IDs",
    {
      run: (run) => {
        run.digests[2] = run.digests[0];
      },
    },
    /another command ID gave the same digest/u,
  ],
  [
    "no Project in the repository's plan",
    planned("previewed", { project: undefined }),
    /the plan inside the Git repository has no Project step/u,
  ],
  [
    "no Project step in the repository's plan",
    planned("previewed", { steps: ["use", "executable", "account"] }),
    /the plan inside the Git repository has no Project step/u,
  ],
  [
    "a Project step outside a repository",
    planned("outside", {
      steps: ["use", "executable", "account", "project"],
    }),
    /the plan outside a Git repository still has a Project/u,
  ],
  [
    "a grant step outside a repository",
    planned("outside", { steps: ["use", "executable", "account", "grant"] }),
    /the plan outside a Git repository still has a Project/u,
  ],
  [
    "a Project named outside a repository",
    planned("outside", { project: "repository" }),
    /the plan outside a Git repository still has a Project/u,
  ],
  [
    "no steps outside a repository",
    planned("outside", { steps: [] }),
    /the plan outside a Git repository still has a Project/u,
  ],
  [
    "another reason outside a repository",
    planned("outside", { noProject: "'--no-project' asked for none" }),
    /the plan outside a Git repository says "'--no-project' asked for none", not "the working directory is not inside a Git repository"/u,
  ],
  [
    "a Project step under --no-project",
    planned("optedOut", {
      steps: ["use", "executable", "account", "project"],
    }),
    /the plan under --no-project still has a Project/u,
  ],
  [
    "another reason under --no-project",
    planned("optedOut", { noProject: undefined }),
    /the plan under --no-project says undefined, not "'--no-project' asked for none"/u,
  ],
  [
    "an account after the unattended refusal",
    counted("afterUnattended", { connections: 1 }),
    /the Node held an account or a Project after the unattended run/u,
  ],
  [
    "a Project after the --no-project refusal",
    counted("afterNoProject", { projects: 1 }),
    /the Node held an account or a Project after the plan piped under --no-project/u,
  ],
  [
    "an account after the changed-choices refusal",
    counted("afterChanged", { connections: 1 }),
    /the Node held an account or a Project after the plan piped with other choices/u,
  ],
  [
    "no account before the stale confirmation",
    counted("beforeMachine", { connections: 0 }),
    /the run recorded no accounts and Projects before the stale confirmation/u,
  ],
  [
    "no account count before the stale confirmation",
    {
      run: (run) => {
        Reflect.deleteProperty(run.counts.beforeMachine ?? {}, "connections");
      },
    },
    /the run recorded no accounts and Projects before the stale confirmation/u,
  ],
  [
    "no Project before the stale confirmation",
    counted("beforeMachine", { projects: 0 }),
    /the run recorded no accounts and Projects before the stale confirmation/u,
  ],
  [
    "no Project count before the stale confirmation",
    {
      run: (run) => {
        Reflect.deleteProperty(run.counts.beforeMachine ?? {}, "projects");
      },
    },
    /the run recorded no accounts and Projects before the stale confirmation/u,
  ],
  [
    "an account the stale confirmation created",
    counted("afterMachine", { connections: 2 }),
    /the confirmation the machine no longer matched changed the accounts or Projects/u,
  ],
  [
    "a Project the stale confirmation created",
    counted("afterMachine", { projects: 2 }),
    /the confirmation the machine no longer matched changed the accounts or Projects/u,
  ],
  [
    "a repeat that failed",
    {
      run: (run) => {
        run.repeat.code = 1;
      },
    },
    /the second setup exited 1, not 0/u,
  ],
  [
    "a repeat that is not done",
    {
      run: (run) => {
        run.repeat.output = run.repeat.output.replace("Already set up.", "");
      },
    },
    /the second setup did not print Already set up\./u,
  ],
  [
    "no receipts before the repeat",
    {
      run: (run) => {
        run.repeat.before = [];
      },
    },
    /the run recorded no receipts before the second setup/u,
  ],
  [
    "a receipt without its ID before the repeat",
    {
      run: (run) => {
        run.repeat.before = [...run.repeat.before, undefined];
      },
    },
    /the run recorded no receipts before the second setup/u,
  ],
  [
    "a receipt the repeat added",
    {
      run: (run) => {
        run.repeat.after = [...run.repeat.after, "receipt_added"];
      },
    },
    /the second setup changed the receipts from 4 to 5/u,
  ],
  [
    "an apply that failed",
    {
      run: (run) => {
        run.applied.code = 70;
      },
    },
    /the apply exited 70/u,
  ],
  [
    "the default slots in the file",
    {
      run: (run) => {
        run.slots = 2;
      },
    },
    /the setup file asks for the default Session slots, so it proves nothing/u,
  ],
  [
    "no slots in the record",
    {
      run: (run) => {
        Reflect.deleteProperty(run, "slots");
      },
    },
    /the setup file asks for the default Session slots, so it proves nothing/u,
  ],
  [
    "no applied Project in the record",
    {
      run: (run) => {
        Reflect.deleteProperty(run.applied, "project");
      },
    },
    /the applied Project undefined is not registered/u,
  ],
];

/** What the Node answers the verifier now. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const LIVE_MISTAKES = [
  [
    "a default as large as the file's slots",
    {
      world: (world) => {
        const found = world.find(([key]) => key === "node status");
        assert.ok(found !== undefined);
        Reflect.set(found[1].body.result, "admissionCaps", {
          defaultAccountSessions: 3,
        });
      },
    },
    /the setup file asks for the default Session slots, so it proves nothing/u,
  ],
  [
    "no default slots in the Node's status",
    {
      world: (world) => {
        const found = world.find(([key]) => key === "node status");
        assert.ok(found !== undefined);
        Reflect.set(found[1].body.result, "admissionCaps", {});
      },
    },
    /the setup file asks for the default Session slots, so it proves nothing/u,
  ],
  [
    "no codex-cli account",
    {
      world: (world) => {
        itemsOf(world, "connection list").length = 0;
      },
    },
    /the Node holds no single codex-cli account/u,
  ],
  [
    "two codex-cli accounts",
    {
      world: (world) => {
        const items = itemsOf(world, "connection list");
        items.push({ ...items[0], connectionId: "connection_second" });
      },
    },
    /the Node holds no single codex-cli account/u,
  ],
  [
    "a disabled account",
    {
      world: (world) => {
        accountOf(world).state = "disabled";
      },
    },
    /the codex-cli account is disabled, not enabled/u,
  ],
  [
    "the default slots on the account",
    {
      world: (world) => {
        accountOf(world).maxConcurrentSessions = 2;
      },
    },
    /the codex-cli account has 2 Session slots, not the file's 3/u,
  ],
  [
    "a claude-code account",
    {
      world: (world) => {
        itemsOf(world, "connection list").push({
          connectionId: "connection_claude",
          executor: "claude-code",
          state: "enabled",
        });
      },
    },
    /the Node holds a claude-code account the file could not set up/u,
  ],
  [
    "the applied Project not registered",
    {
      world: (world) => {
        itemsOf(world, "project list").forEach((item) => {
          item.id = "project_other";
        });
      },
    },
    literally(`the applied Project ${PROJECT} is not registered`),
  ],
  [
    "the applied Project under another name",
    {
      world: (world) => {
        itemsOf(world, "project list").forEach((item) => {
          item.name = "other";
        });
      },
    },
    /the applied Project is other, not the plan's repository/u,
  ],
  [
    "no active grant",
    {
      world: (world) => {
        itemsOf(world, GRANTS).forEach((item) => {
          item.state = "revoked";
        });
      },
    },
    literally(
      `the codex-cli account holds no active grant to the Project ${PROJECT}`,
    ),
  ],
  [
    "a second account creation",
    {
      world: (world) => {
        const items = itemsOf(
          world,
          "receipt list --method connection.create --limit 32",
        );
        items.push({ ...items[0], receiptId: "receipt_second" });
      },
    },
    /the Node holds no single account and Project creation/u,
  ],
  [
    "no Project creation",
    {
      world: (world) => {
        itemsOf(
          world,
          "receipt list --method project.register --limit 32",
        ).length = 0;
      },
    },
    /the Node holds no single account and Project creation/u,
  ],
];

/** Every planted mistake. */
const MISTAKES = [
  ...REFUSAL_MISTAKES,
  ...WORD_MISTAKES,
  ...RECORD_MISTAKES,
  ...LIVE_MISTAKES,
];

void test("the recorded setup-file run holds every refusal the verifier checks", () => {
  assert.deepEqual(Object.keys(recorded.record.refused).toSorted(), [
    "changedChoices",
    "executor",
    "folder",
    "machineChanged",
    "maxSessions",
    "needsPerson",
    "noNode",
    "notJson",
    "projectUnderNoProject",
    "reader",
    "stopped",
    "tooBig",
    "unattended",
    "unknownKey",
    "version",
    "withMaxSessions",
  ]);
});

void test("the setup-file run passes, and fails on a refusal with the wrong exit, error or words or that prints the planted value, a digest that ignores the command ID, a Project step where none belongs, a refusal that created something, a repeat that changed something, or a Node that does not hold the file's setup", () => {
  const green = verdict();
  assert.equal(green.status, 0, green.reason);
  MISTAKES.forEach(([what, change, reason]) => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, `${what} still passes`);
    assert.match(said, reason, what);
  });
});

void test("the setup-file verifier cannot judge a run without its record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
