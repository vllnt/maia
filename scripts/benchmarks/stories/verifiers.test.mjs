import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { runCommand } from "../../lib/process.mjs";

import { FAULTS } from "./lint.mjs";

/**
 * Every verifier runs against a fake CLI whose answers this file writes, so
 * the tests prove a verifier passes on the outcome it checks, fails when that
 * outcome is missing and never passes without a CLI.
 *
 * @typedef {{ body: object; status?: number }} Reply
 * @typedef {ReadonlyArray<readonly [string, Reply]>} World the fake CLI's replies by arguments joined with spaces
 */

const stories = dirname(fileURLToPath(import.meta.url));
const verifiers = join(stories, "verifiers");
const ids = readdirSync(verifiers).map((name) => name.slice(0, -".mjs".length));
const source = (/** @type {string} */ id) =>
  readFileSync(join(verifiers, `${id}.mjs`), "utf8");
const storyFaults = (/** @type {string} */ id) => {
  const story = /** @type {{ faults?: string[] }} */ (
    parse(readFileSync(join(stories, `${id}.yaml`), "utf8"))
  );
  return story.faults ?? [];
};

const scratch = mkdtempSync(join(tmpdir(), "maia-verifiers-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const fake = join(stories, "../../fixtures/bench-stories/fake-maia.sh");
/** What a published canary's CLI answered the audit-trail verifier, recorded after the story's changes. @type {World} */
const auditTrail = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(stories, "../../fixtures/bench-stories/audit-trail.json"),
      "utf8",
    ),
  )
);
/** What a published canary's CLI answered the confirm-before-change verifier, each call keyed `<arguments>#<n>` for its nth call. @type {World} */
const confirmTrail = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(stories, "../../fixtures/bench-stories/confirm-before-change.json"),
      "utf8",
    ),
  )
);
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, { mode: 0o755 });
const [passing = "", failing = ""] = ["passing", "failing"].map((name) => {
  mkdirSync(join(scratch, name));
  const code = name === "passing" ? "0" : "1";
  writeFileSync(
    join(scratch, name, "check.mjs"),
    `process.exitCode = ${code};\n`,
  );
  return join(scratch, name);
});

/** @param {string} command @param {object} result @returns {Reply} */
const ok = (command, result) => ({
  body: { ok: true, result: { command, result } },
});
/** @param {string} command @param {object} result @returns {Reply} */
const flat = (command, result) => ({
  body: { ok: true, result: { command, ...result } },
});
/** @param {number} status @returns {Reply} */
const refusal = (status) => ({
  body: { error: { code: "usage", message: "refused" }, ok: false },
  status,
});
/** @param {string} id @param {object} [extra] */
const row = (id, extra = {}) => ({
  activity: "idle",
  executor: { connectionId: "conn_1" },
  id,
  latestTurnState: "completed",
  node: "local",
  state: "ready",
  ...extra,
});
/** @param {string} input @param {string} responseText @param {number} [totalTokens] @returns {Reply} */
const turn = (input, responseText, totalTokens = 1200) =>
  ok("session turn show", {
    turn: { input: { text: input }, responseText, tokenUsage: { totalTokens } },
  });
/** @param {ReadonlyArray<string | { eventType: string; payload: object }>} types @returns {Reply} */
const events = (types) =>
  ok("session events list", {
    items: types.map((type) =>
      typeof type === "string" ? { eventType: type } : type,
    ),
  });
/** @param {ReadonlyArray<object>} items @param {string} [second] how the second Node answers @returns {Reply} */
const list = (items, second = "reachable") =>
  ok("session list", {
    items,
    nodes: [{ reachability: "reachable" }, { reachability: second }],
  });
/** A Routine whose run has the outcome. @param {string} outcome @returns {Reply} */
const firing = (outcome) =>
  ok("routine show", {
    fires: [{ outcome, triggerKind: "cron", turnState: "completed" }],
  });

const LIST = "session list --all --limit 100";
/** @param {string} id @param {boolean} [content] */
const turnKey = (id, content = false) =>
  `session turn show --session ${id} --latest${content ? " --include-content" : ""}`;
const eventsKey = (/** @type {string} */ id) =>
  `session events list --session ${id} --limit 32`;
const queueKey = (/** @type {string} */ id) => `session turn queue ${id}`;
const receiptsKey = (/** @type {string} */ method) =>
  `receipt list --method ${method} --limit 32`;
const someReceipts = flat("receipt list", { items: [{}] });
const noReceipts = flat("receipt list", { items: [] });
const stuck = [row("s1", { activity: "running", latestTurnState: "running" })];
const typical = ["turn.queued", "turn.started", "turn.completed"];
const busy = [
  "turn.queued",
  "turn.queued",
  "turn.queued",
  "turn.started",
  "turn.completed",
  "turn.started",
  "turn.completed",
];

/** What a Session's turn and events say: s1 gets the codeword, s2 recalls it, and the remote one answers kumquat and queued more turns than it ran. @param {string} id @returns {World} */
const sessionReplies = (id) => {
  const words = new Map([
    ["remote", ["Reply with the word kumquat", "kumquat"]],
    ["s1", ["Remember the codeword marigold", "Noted"]],
    ["s2", ["What is the codeword?", "marigold"]],
  ]);
  const [input = "Fix the failing check", answer = "Done"] =
    words.get(id) ?? [];
  return [
    [turnKey(id), turn(input, answer)],
    [turnKey(id, true), turn(input, answer)],
    [eventsKey(id), events(id === "remote" ? busy : typical)],
    [queueKey(id), ok("session turn queue", { queue: [] })],
  ];
};

/** A Node where every story's outcome holds, with `count` local Sessions and one remote. @param {number} count @returns {World} */
const healthyWorld = (count) => {
  const locals = Array.from({ length: count }, (_, index) =>
    row(`s${String(index + 1)}`, index === 1 ? { parentSessionId: "s1" } : {}),
  );
  const rows = [...locals, row("remote", { node: "node-a" })];
  const connections = ok("connection list", {
    items: [{ connectionId: "conn_1", state: "enabled" }],
  });
  return [
    ...auditTrail,
    ...confirmTrail,
    ...rows.flatMap(({ id }) => sessionReplies(id)),
    [LIST, list(rows)],
    [receiptsKey("approval.respond"), someReceipts],
    [receiptsKey("turn.cancel"), someReceipts],
    ["connection list", connections],
    ["doctor", flat("doctor", { ok: true })],
    ["project list", ok("project list", { items: [{ id: "project_1" }] })],
    ["receipt list", someReceipts],
    ["receipt list --limit 1", someReceipts],
    ["routine list", ok("routine list", { items: [{ id: "routine_1" }] })],
    ["routine show routine_1", firing("started")],
    ["session list --all", ok("session list", { items: rows })],
    ["session show session_unknown", refusal(66)],
    ["status", flat("status", { lifecycle: "ready" })],
    ["version", flat("version", { name: "maia", version: "0.1.0" })],
  ];
};

/** @param {string} id */
const worldSize = (id) => (id === "idle-footprint" ? 8 : 2);

/** `world` with the replies of `patch` instead. @param {World} world @param {World} patch @returns {World} */
const patched = (world, patch) => [...new Map([...world, ...patch])];

/**
 * Runs one verifier and returns its JSON line and exit status. An explicit
 * `fixture: undefined` runs without a fixture.
 * @param {string} id
 * @param {{ cli?: string; faults?: string; fixture?: string; world?: World }} [overrides]
 */
const verify = (id, overrides = {}) => {
  const options = {
    cli,
    faults: FAULTS.join(","),
    fixture: passing,
    world: healthyWorld(worldSize(id)),
    ...overrides,
  };
  const replies = mkdtempSync(join(scratch, "replies-"));
  options.world.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  const { status, stdout } = runCommand({
    arguments: [join(verifiers, `${id}.mjs`)],
    command: process.execPath,
    cwd: scratch,
    environment: {
      ["FAKE_MAIA_REPLIES"]: replies,
      ["MAIA_BENCH_CLI"]: options.cli,
      ["MAIA_BENCH_FAULTS"]: options.faults,
      ["MAIA_BENCH_FIXTURE"]: options.fixture,
    },
    timeoutMilliseconds: 120_000,
  });
  rmSync(replies, { force: true, recursive: true });
  /** @type {{ reason?: string; result: string; story: string }} */
  const line = JSON.parse(stdout);
  return { ...line, status };
};

/**
 * The recorded shapes the audit-trail failures change.
 * @typedef {{ id: string; type: string }} Target
 * @typedef {{ method: string; receiptId: string; target: Target }} Listed
 * @typedef {{ actorId?: string; target: Target }} Shown
 * @typedef {{ sessionCursor: string }} SessionItem
 * @typedef {{ subject: { seq: string; type: string } }} JournalItem
 * @typedef {Record<string, unknown>} Result
 */

/** A deep copy of recorded JSON. @template T @param {T} value @returns {T} */
const copied = (value) => {
  /** @type {unknown} */
  const parsed = JSON.parse(JSON.stringify(value));
  return /** @type {T} */ (parsed);
};

/**
 * The recorded audit-trail reply whose arguments start with `prefix`, with
 * `change` applied to a copy of the command's result.
 * @param {string} prefix @param {(result: Result) => void} change
 * @returns {readonly [string, Reply]}
 */
const auditReply = (prefix, change) => {
  const found = auditTrail.find(([key]) => key.startsWith(prefix));
  assert.ok(found !== undefined, prefix);
  const [key, reply] = found;
  const copy = copied(reply);
  const outer = /** @type {{ result: Result }} */ (copy.body).result;
  change(/** @type {Result | undefined} */ (outer.result) ?? outer);
  return [key, copy];
};

/** The recorded receipt list with `change` applied to its items. @param {(items: Listed[]) => Listed[]} change */
const auditReceipts = (change) =>
  auditReply("receipt list --limit 32", (result) => {
    result.items = change(/** @type {Listed[]} */ (result.items));
  });

/** A copy of the recorded item of a method. @param {ReadonlyArray<Listed>} items @param {string} method @returns {Listed} */
const itemOf = (items, method) => {
  const item = items.find((listed) => listed.method === method);
  assert.ok(item !== undefined, method);
  return copied(item);
};

/** A recorded receipt that `receipt show` printed. @param {Result} result */
const shownOf = (result) => /** @type {Shown} */ (result.receipt);

/** Every recorded `receipt show` reply, with `change` applied to its receipt. @param {(receipt: Shown) => void} change @returns {World} */
const everyShown = (change) =>
  auditTrail
    .filter(([key]) => key.startsWith("receipt show "))
    .map(([key]) =>
      auditReply(key, (result) => {
        change(shownOf(result));
      }),
    );

/** A missing receipt, a wrong target, a gap, a read that wrote a receipt: each fails the audit-trail story for its own reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
const AUDIT_FAILURES = [
  [
    /0 project\.archive\.confirm receipts, not one/u,
    [
      auditReceipts((items) =>
        items.filter(({ method }) => method !== "project.archive.confirm"),
      ),
    ],
  ],
  [
    /2 session\.stop receipts, not one/u,
    [auditReceipts((items) => [itemOf(items, "session.stop"), ...items])],
  ],
  [
    /the project receipts name different targets/u,
    [
      auditReceipts((items) =>
        items.map((item) =>
          item.method === "project.restore.confirm"
            ? { ...item, target: { id: "project_other", type: "project" } }
            : item,
        ),
      ),
      auditReply("receipt show audit-project-restore", (result) => {
        shownOf(result).target.id = "project_other";
      }),
    ],
  ],
  [
    /targets project project_other, not the project its list entry names/u,
    [
      auditReply("receipt show audit-project-create", (result) => {
        shownOf(result).target.id = "project_other";
      }),
    ],
  ],
  [
    /the project\.create\.confirm receipt names no actor/u,
    everyShown((receipt) => {
      delete receipt.actorId;
    }),
  ],
  [
    /the receipts name anonymous, not the local person's actor_local_user/u,
    everyShown((receipt) => {
      receipt.actorId = "anonymous";
    }),
  ],
  [
    /a receipt no change of the story explains: project\.list/u,
    [
      auditReceipts((items) => [
        { ...itemOf(items, "session.stop"), method: "project.list" },
        ...items,
      ]),
    ],
  ],
  [
    /the receipts name different actors/u,
    [
      auditReply("receipt show audit-project-archive", (result) => {
        shownOf(result).actorId = "actor_other";
      }),
    ],
  ],
  [
    /event list has a gap: 4 then 6/u,
    [
      auditReply("session events list --session", (result) => {
        result.items = /** @type {SessionItem[]} */ (result.items).filter(
          (item) => item.sessionCursor !== "5",
        );
      }),
    ],
  ],
  [
    /the journal of session-activity \S+ has a gap: 1 then 3/u,
    [
      auditReply("events read --limit 100", (result) => {
        result.events = /** @type {JournalItem[]} */ (result.events).filter(
          ({ subject }) =>
            subject.type !== "session-activity" || subject.seq !== "2",
        );
      }),
    ],
  ],
  [
    /the journal is out of order/u,
    [
      auditReply("events read --limit 100", (result) => {
        result.events = /** @type {JournalItem[]} */ (
          result.events
        ).toReversed();
      }),
    ],
  ],
  [
    /a receipt no change of the story explains: receipt\.get/u,
    [
      auditReceipts((items) => [
        { ...itemOf(items, "session.stop"), method: "receipt.get" },
        ...items,
      ]),
    ],
  ],
];

/** The result inside a recorded reply. @param {Reply} recorded @returns {Result} */
const resultIn = (recorded) => {
  const outer = /** @type {{ result: Result }} */ (recorded.body).result;
  return /** @type {Result | undefined} */ (outer.result) ?? outer;
};

/** A copy of the recorded confirm-before-change call `key`. @param {string} key @returns {Reply} */
const recordedReply = (key) => {
  const found = confirmTrail.find(([recorded]) => recorded === key);
  assert.ok(found !== undefined, key);
  return copied(found[1]);
};

/** The recorded call `key`, with `change` applied to a copy of its result. @param {string} key @param {(result: Result) => void} change @returns {readonly [string, Reply]} */
const confirmReply = (key, change) => {
  const copy = recordedReply(key);
  change(resultIn(copy));
  return [key, copy];
};

/** The story's Project and the set-up one, as the canary named them. */
const [STORY, OTHER] = [
  "project_b23b849147f547e38249678cd74416d7",
  "project_41e65c2bbfab4c00a08ed9048fdcc772",
];
const ARCHIVE = "project archive --confirm-stdin";
const archiveReceipts =
  "receipt list --method project.archive.confirm --limit 32";
const restoreReceipts =
  "receipt list --method project.restore.confirm --limit 32";

/** A recorded Project at another revision, archived or not. @param {string} key @param {string} revision @param {boolean} archived */
const projectAt = (key, revision, archived) =>
  confirmReply(key, (result) => {
    const project = /** @type {{ archivedAt?: string; revision: string }} */ (
      result.project
    );
    project.revision = revision;
    if (archived) project.archivedAt = "2026-12-16T01:26:01.248Z";
    else delete project.archivedAt;
  });

/** The recorded receipt list `key` with the first archive receipt `count` times. @param {string} key @param {number} count */
const receiptsTimes = (key, count) =>
  confirmReply(key, (result) => {
    const [first] = /** @type {Listed[]} */ (
      resultIn(recordedReply(`${archiveReceipts}#2`)).items
    );
    result.items = Array.from({ length: count }, () => first);
    result.count = count;
  });

/** The recorded confirmation, as the Node would answer the call `key` had it accepted it. @param {string} key */
const accepted = (key) =>
  /** @type {const} */ ([key, recordedReply(`${ARCHIVE}#3`)]);

/** The recorded confirmation `key`, refused with another code. @param {string} key @param {string} code */
const refusedWith = (key, code) =>
  /** @type {const} */ ([
    key,
    { body: { error: { code, message: "refused" }, ok: false }, status: 70 },
  ]);

/** A preview that changed state, a confirmation that is not bound or not applied once, a retry that applied it again: each fails the confirm-before-change story for its own reason. @type {ReadonlyArray<readonly [RegExp, World]>} */
const CONFIRM_FAILURES = [
  [
    /before the confirmation, \S+ is at 2 archived, not 1/u,
    [projectAt(`project show ${STORY}#2`, "2", true)],
  ],
  [
    /before the confirmation, 1 archive receipts, not 0/u,
    [receiptsTimes(`${archiveReceipts}#1`, 1)],
  ],
  [
    /the preview names project\.archive\.preview of project_41e/u,
    [
      confirmReply("project archive --input-stdin --dry-run#1", (result) => {
        result.projectId = OTHER;
      }),
    ],
  ],
  [
    /a confirmation aimed at another project was not refused/u,
    [accepted(`${ARCHIVE}#1`)],
  ],
  [
    /a confirmation under another command ID was not refused/u,
    [accepted(`${ARCHIVE}#2`)],
  ],
  [
    /another project was not refused with storage_conflict: exit 70, invalid_argument/u,
    [refusedWith(`${ARCHIVE}#1`, "invalid_argument")],
  ],
  [
    /before the confirmation, project_41e\S+ is at 2, not 1/u,
    [projectAt(`project show ${OTHER}#2`, "2", false)],
  ],
  [
    /maia project archive --confirm-stdin was refused: storage_conflict/u,
    [refusedWith(`${ARCHIVE}#3`, "storage_conflict")],
  ],
  [
    /the confirmation was delivered duplicate/u,
    [
      confirmReply(`${ARCHIVE}#3`, (result) => {
        result.delivery = "duplicate";
      }),
    ],
  ],
  [
    /the receipt names project\.archive\.confirm of project project_41e/u,
    [
      confirmReply(`${ARCHIVE}#3`, (result) => {
        /** @type {Listed} */ (result.receipt).target.id = OTHER;
      }),
    ],
  ],
  [
    /is not at 2 archived after the confirmation/u,
    [projectAt(`project show ${STORY}#3`, "1", false)],
  ],
  [
    /2 archive receipts after the confirmation, not its one/u,
    [receiptsTimes(`${archiveReceipts}#2`, 2)],
  ],
  [
    /a retry was delivered new/u,
    [
      confirmReply(`${ARCHIVE}#4`, (result) => {
        result.delivery = "new";
      }),
    ],
  ],
  [
    /a retry was delivered duplicate, receipt receipt_other/u,
    [
      confirmReply(`${ARCHIVE}#4`, (result) => {
        /** @type {Listed} */ (result.receipt).receiptId = "receipt_other";
      }),
    ],
  ],
  [
    /after a retry, \S+ is at 3 archived, not 2 archived/u,
    [projectAt(`project show ${STORY}#4`, "3", true)],
  ],
  [
    /after a retry, 2 archive receipts, not 1/u,
    [receiptsTimes(`${archiveReceipts}#4`, 2)],
  ],
  [
    /the archive's confirmation reused for a restore was not refused/u,
    [accepted("project restore --confirm-stdin#1")],
  ],
  [
    /after the reused confirmation, \S+ is at 3, not 2 archived/u,
    [projectAt(`project show ${STORY}#5`, "3", false)],
  ],
  [
    /after the reused confirmation, a restore receipt/u,
    [receiptsTimes(`${restoreReceipts}#3`, 1)],
  ],
];

/** What a Node with the story's outcome missing looks like: replies to swap into the healthy one. @type {ReadonlyArray<readonly [string, World]>} */
const MUTATIONS = [
  ["audit-trail", AUDIT_FAILURES[0]?.[1] ?? []],
  ["confirm-before-change", CONFIRM_FAILURES[0]?.[1] ?? []],
  ["bad-input", [["session show session_unknown", refusal(1)]]],
  ["first-run", [["status", flat("status", { lifecycle: "starting" })]]],
  ["fork", [[turnKey("s2", true), turn("What is the codeword?", "no idea")]]],
  [
    "idle-footprint",
    [
      [
        LIST,
        list(Array.from({ length: 7 }, (_, index) => row(`i${String(index)}`))),
      ],
    ],
  ],
  ["install", [["version", flat("version", { name: "other", version: "1" })]]],
  ["json-scripting", [["receipt list", refusal(70)]]],
  ["login-reuse", [["connection list", ok("connection list", { items: [] })]]],
  ["long-task", [[LIST, list(stuck)]]],
  ["multi-repository", [[LIST, list(stuck)]]],
  [
    "non-interactive-permission",
    [[receiptsKey("approval.respond"), noReceipts]],
  ],
  ["observability", [[eventsKey("s2"), events(["turn.queued"])]]],
  ["parallel-sessions", [[LIST, list([row("s1"), row("s2"), ...stuck])]]],
  [
    "provider-connect",
    [["connection list", ok("connection list", { items: [] })]],
  ],
  ["queue-and-cancel", [[receiptsKey("turn.cancel"), noReceipts]]],
  [
    "remote-node",
    [[LIST, list([row("s1"), row("remote", { node: "node-a" })], "down")]],
  ],
  ["schedule", [["routine show routine_1", firing("skipped")]]],
  ["self-setup", [["doctor", flat("doctor", { ok: false })]]],
  [
    "start-and-send",
    [[turnKey("remote", true), turn("Reply with the word kumquat", "nope")]],
  ],
  ["steer", [[eventsKey("remote"), events(typical)]]],
  ["sub-agent", [[LIST, list([row("s1"), row("s2")])]]],
  ["token-efficiency", [[turnKey("s1"), turn("Fix it", "Done", 0)]]],
  ["unattended-goal", [[LIST, list(stuck)]]],
];

/** A turn still waits on one Session. @type {World} */
const waiting = [
  [queueKey("s2"), ok("session turn queue", { queue: [{ turnId: "turn_9" }] })],
];

/** A `turn.failed` event; an unknown outcome marks a cut turn. @param {string} state @param {string} reason */
const failedTurn = (state, reason) => ({
  eventType: "turn.failed",
  payload: { reason, state },
});

/** The latest turn of s1 completed, but a stop cut an earlier one and nothing resumed it. @type {World} */
const cutEarlier = [
  [
    eventsKey("s1"),
    events([
      "turn.queued",
      "turn.started",
      failedTurn("outcome-unknown", "runtime_exited"),
      ...typical,
    ]),
  ],
];

/** s1 holds a queued turn a person cancelled before it ran. @type {World} */
const cancelledQueued = [
  [
    eventsKey("s1"),
    events([...typical, "turn.queued", failedTurn("failed", "turn_rejected")]),
  ],
];

/** Exit status of the stories that cannot pass on a healthy Node. @type {Map<string, number>} */
const unchecked = new Map([
  ["signed-trigger", 3],
  ["uninstall", 1],
]);

void test("a Node with the outcome passes every story that can be checked now", () => {
  ids.forEach((id) => {
    const { reason, status } = verify(id);
    assert.equal(
      status,
      unchecked.get(id) ?? 0,
      `${id}: ${reason ?? "no reason"}`,
    );
  });
});

const unsupportedOrPass = new Map([
  ["signed-trigger", 3],
  ["uninstall", 0],
]);

void test("without a CLI only the uninstall story passes", () => {
  ids.forEach((id) => {
    const { status } = verify(id, { cli: join(scratch, "absent") });
    assert.equal(status, unsupportedOrPass.get(id) ?? 1, id);
  });
});

void test("every story fails when its own outcome is missing", () => {
  const settled = ids.filter((id) => source(id).includes("settledNode();"));
  const covered = new Set(MUTATIONS.map(([id]) => id));
  assert.deepEqual(
    ids.filter(
      (id) => !covered.has(id) && !unchecked.has(id) && !settled.includes(id),
    ),
    [],
    "a story needs an entry in MUTATIONS",
  );
  MUTATIONS.forEach(([id, replies]) => {
    const world = patched(healthyWorld(worldSize(id)), replies);
    const { reason, status } = verify(id, { world });
    assert.equal(status, 1, `${id} still passes: ${reason ?? "no reason"}`);
  });
  settled.forEach((id) => {
    const world = patched(healthyWorld(worldSize(id)), waiting);
    assert.equal(
      verify(id, { world }).status,
      1,
      `${id} accepts a waiting turn`,
    );
    const cut = patched(healthyWorld(worldSize(id)), cutEarlier);
    assert.equal(
      verify(id, { world: cut }).status,
      1,
      `${id} accepts an earlier turn that was cut`,
    );
  });
});

void test("a settled Node reads every page of events for a cut turn", () => {
  const firstPage = Array.from({ length: 32 }, () => "turn.queued");
  const world = patched(healthyWorld(worldSize("resume-after-kill")), [
    [
      eventsKey("s1"),
      ok("session events list", {
        items: firstPage.map((eventType) => ({ eventType })),
        nextSessionCursor: "32",
      }),
    ],
    [
      `${eventsKey("s1")} --after 32`,
      events([failedTurn("outcome-unknown", "runtime_exited"), ...typical]),
    ],
  ]);
  const { reason, status } = verify("resume-after-kill", { world });
  assert.equal(status, 1);
  assert.match(reason ?? "", /s1 has 1 turn\(s\) cut and never resumed/u);
});

void test("a settled Node may hold a queued turn a person cancelled", () => {
  const world = patched(healthyWorld(worldSize("queue-and-cancel")), [
    ...cancelledQueued,
    [
      eventsKey("s2"),
      events([
        ...typical,
        "turn.queued",
        failedTurn("failed", "turn_rejected"),
      ]),
    ],
  ]);
  const { reason, status } = verify("queue-and-cancel", { world });
  assert.equal(status, 0, reason ?? "no reason");
});

void test("a story that needs a fixture is unsupported without one and fails when it fails", () => {
  const needing = ids.filter((id) => source(id).includes("fixture();"));
  assert.equal(needing.length > 0, true);
  needing.forEach((id) => {
    assert.equal(verify(id, { fixture: undefined }).status, 3, id);
    assert.equal(verify(id, { fixture: failing }).status, 1, id);
  });
});

void test("a story with a fault is unsupported until that fault fires", () => {
  const faulted = ids.filter((id) => storyFaults(id).length > 0);
  assert.equal(faulted.length, 5);
  faulted.forEach((id) => {
    const { reason, status } = verify(id, { faults: "" });
    assert.equal(status, 3, id);
    assert.match(reason ?? "", /fault did not fire/u);
  });
});

void test("the audit trail recorded from a canary passes, and fails on a missing receipt, a wrong target, a gap or a read that wrote one", () => {
  assert.equal(verify("audit-trail", { world: auditTrail }).status, 0);
  const missed = AUDIT_FAILURES.flatMap(([reason, replies]) => {
    const { reason: said = "", status } = verify("audit-trail", {
      world: patched(auditTrail, replies),
    });
    return status === 1 && reason.test(said)
      ? []
      : [`${String(reason)}: exit ${String(status)}, ${said}`];
  });
  assert.deepEqual(missed, []);
});

void test("the confirm-before-change replies recorded from a canary pass, and fail on a change before the confirmation, an unbound confirmation, one not applied once, or a retry applied again", () => {
  const { reason, status } = verify("confirm-before-change", {
    world: confirmTrail,
  });
  assert.equal(status, 0, reason);
  const missed = CONFIRM_FAILURES.flatMap(([expected, replies]) => {
    const { reason: said = "", status: code } = verify(
      "confirm-before-change",
      { world: patched(confirmTrail, replies) },
    );
    return code === 1 && expected.test(said)
      ? []
      : [`${String(expected)}: exit ${String(code)}, ${said}`];
  });
  assert.deepEqual(missed, []);
});
