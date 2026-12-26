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
 * the Node gave the verifier's own reads, as a `canary-verify` run with
 * `record` on kept them from the published packages. Each case changes one
 * value and must fail the verifier for its own reason.
 *
 * @typedef {{ body: { ok: boolean; result: { result?: Record<string, unknown> } & Record<string, unknown> }; status?: number }} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ code: number | null; stderr: string; stdout: string }} Refused
 * @typedef {{ error?: { code?: string; message?: string }; hint?: string; ok?: boolean; result?: { result?: { preview?: { plan?: { digest?: string } } } } }} Body
 * @typedef {{ connections: number; projects: number }} Count
 * @typedef {{ digest?: string; noProject?: string; project?: string; steps: string[] }} Plan
 * @typedef {{ applied: { code: number; project?: string }; counts: Record<string, Count>; digests: Array<string | undefined>; optedOut: Plan; outside: Plan; planted: string; previewed: Plan; readerStatus: number; refused: Record<string, Refused>; rejected?: string; repeat: { after: string[]; before: unknown[]; code: number; output: string }; slots?: number }} Run
 * @typedef {Readonly<{ record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/setup-file.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
/** @type {{ record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/onboarding/setup-file.json"),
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

/** The stream of a refusal that holds its JSON body. @param {Refused} refusal @returns {"stderr" | "stdout"} */
const streamOf = (refusal) =>
  refusal.stdout.trim().startsWith("{") ? "stdout" : "stderr";

/** Changes the JSON body of a refusal in place. @param {Refused} refusal @param {(body: Body) => void} change */
const withBody = (refusal, change) => {
  const stream = streamOf(refusal);
  /** @type {Body} */
  const body = JSON.parse(refusal[stream]);
  change(body);
  refusal[stream] = JSON.stringify(body);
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

/** A change to the refusal `name`. @param {string} name @param {(refusal: Refused) => void} change @returns {Change} */
const onRefusal = (name, change) => ({
  run: (run) => {
    change(refusalOf(run, name));
  },
});

/**
 * One mistake per check of the refusal `name`: its exit code, `ok`, its
 * error code and the planted value.
 * @param {string} name @param {Refused} exit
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
    onRefusal(name, (refusal) => {
      withBody(refusal, (body) => Object.assign(body, { ok: true }));
    }),
    literally(`the ${name} setup printed no ok: false`),
  ],
  [
    `${name} failing for another code`,
    onRefusal(name, (refusal) => {
      withBody(refusal, (body) => {
        body.error = { ...body.error, code: "internal_error" };
      });
    }),
    literally(`the ${name} setup failed internal_error`),
  ],
  [
    `${name} printing the planted value`,
    onRefusal(name, (refusal) => {
      refusal.stdout += recorded.record.planted;
    }),
    literally(`the ${name} setup printed the planted value`),
  ],
];

/** Every refusal the record holds, each with its mistakes (`mistakesOf`) and a record without it. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const REFUSAL_MISTAKES = Object.entries(recorded.record.refused)
  .filter(([name]) => name !== "needsPerson")
  .flatMap(([name, exit]) => [
    ...mistakesOf(name, exit),
    [
      `no ${name} refusal`,
      { run: (run) => Reflect.deleteProperty(run.refused, name) },
      literally(`the run recorded no ${name} refusal`),
    ],
  ]);

/** The words each refusal's message must say, as the verifier lists them. */
const WORDS = /** @type {ReadonlyArray<readonly [string, string]>} */ ([
  ["folder", "must name a file of at most 8192 bytes"],
  ["missing", "must name a readable UTF-8 file"],
  ["tooBig", "must name a file of at most 8192 bytes"],
  ["notJson", "must hold one JSON document"],
  ["unknownKey", 'must not hold the key "fake_unknown_key"'],
  ["version", 'must hold { "version": 1'],
  ["executor", 'must hold { "version": 1'],
  ["noExecutors", 'must hold { "version": 1'],
  ["twiceExecutor", 'must hold { "version": 1'],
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
  ["reader", "connection.system.preview"],
]);

/** A message without one word it must say. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const WORD_MISTAKES = WORDS.map(([name, word]) => [
  `${name} not saying ${word}`,
  {
    run: (run) => {
      withBody(refusalOf(run, name), (body) => {
        body.error = {
          ...body.error,
          message: String(body.error?.message).replaceAll(word, ""),
        };
      });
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
    /the run recorded no three sha256 digests of its previews/u,
  ],
  [
    "no digest under another command ID",
    {
      run: (run) => {
        run.digests[2] = undefined;
      },
    },
    /the run recorded no three sha256 digests of its previews/u,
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
    /the plan inside the Git repository has no Project and grant steps/u,
  ],
  [
    "no Project step in the repository's plan",
    planned("previewed", { steps: ["use", "executable", "account"] }),
    /the plan inside the Git repository has no Project and grant steps/u,
  ],
  [
    "no grant step in the repository's plan",
    planned("previewed", {
      steps: ["use", "executable", "account", "project"],
    }),
    /the plan inside the Git repository has no Project and grant steps/u,
  ],
  [
    "a digest of another form",
    {
      run: (run) => {
        run.digests = run.digests.map((digest) =>
          String(digest).replace("sha256:", "sha1:"),
        );
      },
    },
    /the run recorded no three sha256 digests of its previews/u,
  ],
  [
    "a digest of another length",
    {
      run: (run) => {
        run.digests = run.digests.map((digest) => `${String(digest)}0`);
      },
    },
    /the run recorded no three sha256 digests of its previews/u,
  ],
  [
    "no rejected number",
    {
      run: (run) => {
        Reflect.deleteProperty(run, "rejected");
      },
    },
    /the run recorded no rejected number/u,
  ],
  ...["version", "maxSessions"].map(
    (name) =>
      /** @type {const} */ ([
        `${name} printing the rejected number`,
        onRefusal(name, (refusal) => {
          withBody(refusal, (body) => {
            body.error = {
              ...body.error,
              message: `${String(body.error?.message)} ${String(recorded.record.rejected)}`,
            };
          });
        }),
        literally(
          `the ${name} setup printed the rejected ${String(recorded.record.rejected)}`,
        ),
      ]),
  ),
  [
    "a stale confirmation that names no way to finish",
    onRefusal("machineChanged", (refusal) => {
      withBody(refusal, (body) => {
        Reflect.deleteProperty(body, "hint");
      });
    }),
    /the confirmation the machine no longer matched does not name 'maia setup --non-interactive --config <path> --yes'/u,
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
    literally(`the applied Project undefined is not the plan's ${PROJECT}`),
  ],
  [
    "another applied Project in the record",
    {
      run: (run) => {
        run.applied.project = "project_other";
      },
    },
    literally(`the applied Project project_other is not the plan's ${PROJECT}`),
  ],
];

/** The resume command a person's setup names. */
const RESUME = "maia setup --non-interactive --config <path> --yes";

/** A change to the message of the run that needed a person. @param {(message: string) => string} change @returns {Change} */
const personSays = (change) =>
  onRefusal("needsPerson", (refusal) => {
    withBody(refusal, (body) => {
      body.error = {
        ...body.error,
        message: change(String(body.error?.message)),
      };
    });
  });

/** The run listing a CLI that needs a person. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const PERSON_MISTAKES = [
  [
    "needsPerson exiting 0",
    onRefusal("needsPerson", (refusal) => Object.assign(refusal, { code: 0 })),
    /the setup that needed a person exited 0, not 66/u,
  ],
  [
    "no needsPerson refusal",
    { run: (run) => Reflect.deleteProperty(run.refused, "needsPerson") },
    /the setup that needed a person exited undefined, not 66/u,
  ],
  [
    "needsPerson's body on standard error",
    onRefusal("needsPerson", (refusal) => {
      Object.assign(refusal, { stderr: refusal.stdout, stdout: "" });
    }),
    /the setup that needed a person printed no JSON body on its standard output/u,
  ],
  [
    "needsPerson printing ok: true",
    onRefusal("needsPerson", (refusal) => {
      withBody(refusal, (body) => Object.assign(body, { ok: true }));
    }),
    /the setup that needed a person printed no ok: false/u,
  ],
  [
    "needsPerson failing for another code",
    onRefusal("needsPerson", (refusal) => {
      withBody(refusal, (body) => {
        body.error = { ...body.error, code: "internal_error" };
      });
    }),
    /the setup that needed a person failed internal_error, not resource_not_found/u,
  ],
  [
    "needsPerson naming another CLI",
    personSays((message) =>
      message.replace("for claude-code", "for codex-cli"),
    ),
    /the setup that needed a person does not name claude-code and why/u,
  ],
  [
    "needsPerson giving another reason",
    personSays((message) =>
      message.replace(
        /not installed|signed out; sign in with the CLI itself first/u,
        "Maia could not read its sign-in",
      ),
    ),
    /the setup that needed a person does not name claude-code and why/u,
  ],
  [
    "needsPerson naming no way to finish",
    personSays((message) => message.replace(RESUME, "maia setup")),
    literally(`the setup that needed a person does not name '${RESUME}'`),
  ],
  [
    "needsPerson printing no plan",
    onRefusal("needsPerson", (refusal) => {
      withBody(refusal, (body) => {
        Reflect.deleteProperty(body.result?.result?.preview ?? {}, "plan");
      });
    }),
    /the setup that needed a person printed no plan in its result/u,
  ],
  [
    "needsPerson printing the planted value",
    onRefusal("needsPerson", (refusal) => {
      refusal.stderr += recorded.record.planted;
    }),
    /the setup that needed a person printed the planted value/u,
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
    /the codex-cli account is disabled with a system-default config root, not an enabled system default/u,
  ],
  [
    "an account with its own config root",
    {
      world: (world) => {
        accountOf(world).configRoot = { kind: "custom" };
      },
    },
    /the codex-cli account is enabled with a custom config root, not an enabled system default/u,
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
        ["connection list", "connection list#2"].forEach((key) => {
          itemsOf(world, key).push({
            connectionId: "connection_claude",
            executor: "claude-code",
            state: "enabled",
          });
        });
      },
    },
    /the Node holds a claude-code account the file could not set up/u,
  ],
  [
    "the plan's Project under another name",
    {
      world: (world) => {
        itemsOf(world, "project list").forEach((item) => {
          item.name = "other";
        });
      },
    },
    /the plan's Project repository is not registered/u,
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
    /the codex-cli account holds no active grant to the Project repository/u,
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
  ...PERSON_MISTAKES,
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
    "missing",
    "needsPerson",
    "noExecutors",
    "noNode",
    "notJson",
    "projectUnderNoProject",
    "reader",
    "stopped",
    "tooBig",
    "twiceExecutor",
    "unattended",
    "unknownKey",
    "version",
    "withMaxSessions",
  ]);
});

void test("the setup-file run passes, and fails on a refusal with the wrong exit, error or words or that prints the planted value, a digest that ignores the command ID, a Project step where none belongs, a refusal that created something, a repeat that changed something, or a Node that does not hold the file's setup", () => {
  const green = verdict();
  assert.equal(green.status, 0, green.reason);
  const missed = MISTAKES.filter(([, change, reason]) => {
    const { reason: said, status } = verdict(change);
    return status !== 1 || !reason.test(said);
  }).map(([what]) => what);
  assert.deepEqual(missed, [], `${String(missed.length)} mistakes still pass`);
});

void test("the setup-file run passes when the CLI that needs a person is signed out, as on a host that has it", () => {
  const signedOut =
    "signed out; sign in with the CLI itself first; run 'claude auth login'";
  const changed = personSays((message) => {
    assert.ok(message.includes("(not installed)"), message);
    return message.replace("not installed", signedOut);
  });
  const signedOutRun = verdict(changed);
  assert.equal(signedOutRun.status, 0, signedOutRun.reason);
});

void test("the setup-file verifier cannot judge a run without its record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
